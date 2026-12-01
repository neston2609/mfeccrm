import { BadRequestException, ConflictException, UnauthorizedException } from '@nestjs/common';
import { AppService } from './app.service';

describe('AppService status and identity guards', () => {
  const db: any = {
    customerReference: { findFirst: jest.fn(), upsert: jest.fn() },
    ticket: { findUnique: jest.fn(), update: jest.fn(), findUniqueOrThrow: jest.fn() },
    serviceRequest: { update: jest.fn() },
    ticketActivity: { create: jest.fn() },
    auditLog: { create: jest.fn() },
    $transaction: jest.fn(async (fn: any) => fn(db)),
  };
  const provider: any = { searchCustomers: jest.fn() };
  const factory: any = { get provider() { return provider; }, providerName: 'MOCK' };
  const service = new AppService(db, factory);

  beforeEach(() => jest.clearAllMocks());

  it('marks a candidate as exact only for normalized CIF or customer ID', async () => {
    provider.searchCustomers.mockResolvedValue({ items: [{ id: 'BANK-ID-1', cif: 'CIF-123', englishName: 'Ann Customer', idNumber: '1234567890123' }], total: 1, page: 1, pageSize: 20, totalPages: 1, source: 'MOCK' });
    const byCif = await service.searchCustomers(' cif-123 ');
    expect(byCif.items[0].exactMatch).toBe(true);
    const partial = await service.searchCustomers('Ann');
    expect(partial.items[0].exactMatch).toBe(false);
    const nameCandidate = await service.searchCustomers('Ann Customer');
    expect(nameCandidate.items[0].exactMatch).toBe(false);
    expect((partial.items[0] as any).idNumber).not.toBe('1234567890123');
  });

  it('does not allow a service request to bypass approval endpoints', async () => {
    db.ticket.findUnique.mockResolvedValue({ id: 't1', type: 'SERVICE_REQUEST', status: 'PENDING_APPROVAL' });
    await expect(service.transitionTicket({ id: 'u1', username: 'maker' }, 't1', 'APPROVED')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects unsupported ticket statuses', async () => {
    db.ticket.findUnique.mockResolvedValue({ id: 't2', type: 'CASE', status: 'NEW' });
    await expect(service.transitionTicket({ id: 'u1', username: 'agent' }, 't2', 'APPROVED')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('prevents stale or already-decided approvals', async () => {
    (db as any).approvalTask = { findUnique: jest.fn().mockResolvedValue({ id: 'a1', status: 'APPROVED' }) };
    await expect(service.decideApproval({ id: 'u2' }, 'a1', 'APPROVED', '')).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses implicit customer linking when a Customer 360 profile is requested', async () => {
    (db as any).customerReference.findFirst.mockResolvedValue(null);
    provider.getCustomer360 = jest.fn().mockResolvedValue({ id: 'BANK-ID-1' });
    await expect(service.getCustomer360('BANK-ID-1')).rejects.toThrow('explicitly selected and linked');
    expect((db as any).customerReference.upsert).not.toHaveBeenCalled();
  });

  it('masks identifiers and tokens in nested Banking profile projections', async () => {
    (db as any).customerReference.findFirst.mockResolvedValue({ id: 'r1', bankingCustomerId: 'BANK-ID-1' });
    provider.getCustomer360 = jest.fn().mockResolvedValue({ customer: { id: 'BANK-ID-1', nationalId: '1234567890123', email: 'name@example.test' }, accounts: [{ accountNumber: '1234567890123456', account: '987654321' }], authorization: 'secret-token', cvv: '123' });
    (db as any).ticket.findMany = jest.fn().mockResolvedValue([]);
    const result = await service.getCustomer360('BANK-ID-1');
    expect(result.banking).toMatchObject({ customer: { id: expect.stringMatching(/^ref-/), nationalId: '••••••••0123', email: 'n•••@example.test' }, accounts: [{ accountNumber: '••••••••3456', account: '•••••4321' }] });
    expect(result.banking).not.toHaveProperty('authorization');
    expect(result.banking).not.toHaveProperty('cvv');
  });
});

describe('AppService authentication hardening', () => {
  const db: any = {
    session: { deleteMany: jest.fn(), create: jest.fn(), findUnique: jest.fn() },
    authLoginAttempt: { deleteMany: jest.fn(), count: jest.fn(), create: jest.fn() },
    user: { findUnique: jest.fn() },
  };
  const service = new AppService(db, {} as any);

  beforeEach(() => {
    jest.clearAllMocks();
    db.authLoginAttempt.count.mockResolvedValue(0);
    service.ensureBootstrapAdmin = jest.fn().mockResolvedValue(undefined);
  });

  it('stores only keyed identifiers for invalid login attempts', async () => {
    const originalSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = 'test-only-secret-with-at-least-32-bytes';
    db.user.findUnique.mockResolvedValue(null);
    try {
      await expect(service.login('admin', 'wrong-password', '192.0.2.10')).rejects.toBeInstanceOf(UnauthorizedException);
      const stored = db.authLoginAttempt.create.mock.calls[0][0].data;
      expect(stored.usernameHash).not.toContain('admin');
      expect(stored.ipHash).not.toContain('192.0.2.10');
      expect(stored.success).toBe(false);
    } finally {
      if (originalSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = originalSecret;
    }
  });

  it('blocks attempts at the per-account threshold before password lookup', async () => {
    db.authLoginAttempt.count.mockImplementation(async ({ where }: any) => where.usernameHash ? 5 : 0);
    await expect(service.login('admin', 'anything', '192.0.2.10')).rejects.toMatchObject({ status: 429 });
    expect(db.user.findUnique).not.toHaveBeenCalled();
    expect(db.authLoginAttempt.create).not.toHaveBeenCalled();
  });

  it('counts overlong password attempts without invoking bcrypt', async () => {
    await expect(service.login('admin', 'x'.repeat(1025), '192.0.2.10')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(db.user.findUnique).not.toHaveBeenCalled();
    expect(db.authLoginAttempt.create).toHaveBeenCalledWith({ data: expect.objectContaining({ success: false }) });
  });

  it('stores only a keyed digest for a new session and authenticates the opaque token', async () => {
    const bcrypt = await import('bcryptjs');
    const originalSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = 'test-only-secret-with-at-least-32-bytes';
    const passwordHash = await bcrypt.hash('correct horse battery staple', 4);
    db.user.findUnique.mockResolvedValue({ id: 'u1', username: 'admin', displayName: 'Admin', passwordHash, active: true, roles: [{ role: { code: 'ADMIN' } }] });
    db.session.create.mockImplementation(async ({ data }: any) => { db.session.findUnique.mockResolvedValue({ expiresAt: new Date(Date.now() + 60_000), user: { id: 'u1', username: 'admin', displayName: 'Admin', active: true, roles: [{ role: { code: 'ADMIN' } }] } }); return data; });
    try {
      const login = await service.login('admin', 'correct horse battery staple', '192.0.2.10');
      const storedHash = db.session.create.mock.calls[0][0].data.tokenHash;
      expect(storedHash).not.toBe(login.token);
      expect(storedHash).toHaveLength(64);
      await expect(service.authenticate(login.token)).resolves.toMatchObject({ id: 'u1', roles: ['ADMIN'] });
    } finally {
      if (originalSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = originalSecret;
    }
  });
});
