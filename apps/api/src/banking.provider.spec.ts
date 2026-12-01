import { BankOfMFECProvider } from './banking.provider';

describe('BankOfMFECProvider response and diagnostic hardening', () => {
  const db: any = {
    integrationLog: { create: jest.fn() },
    bankingConnection: { updateMany: jest.fn() },
  };
  const provider = new BankOfMFECProvider(db);
  const env = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NODE_ENV = 'production';
    process.env.BANKING_BASE_URL = 'https://bank.example/core';
    process.env.BANKING_ALLOWED_HOSTS = 'bank.example';
    process.env.BANKING_BASIC_USERNAME = 'crm-reader';
    process.env.BANKING_BASIC_PASSWORD = 'not-a-real-password';
  });

  afterAll(() => {
    global.fetch = originalFetch;
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
  });

  it('redacts account/card response PII and never writes raw identifiers to integration logs', async () => {
    global.fetch = jest.fn().mockResolvedValue(new Response(JSON.stringify([{ cardNumber: '4111111111111234', cvv: '123', phoneNumber: '+66123456789', emailAddress: 'customer@example.test', status: 'ACTIVE' }]), { status: 200, headers: { 'content-type': 'application/json' } })) as any;

    const result = await provider.getCardTransactions('sensitive-card-id');

    expect(result).toEqual([{ cardNumber: '••••••••1234', phoneNumber: '••••6789', emailAddress: 'c•••@example.test', status: 'ACTIVE' }]);
    expect((global.fetch as jest.Mock).mock.calls[0][1]).toMatchObject({ redirect: 'error' });
    const log = db.integrationLog.create.mock.calls[0][0].data;
    expect(log.path).not.toContain('sensitive-card-id');
    expect(JSON.stringify(log)).not.toContain('sensitive-card-id');
    expect(JSON.stringify(log)).not.toContain('not-a-real-password');
  });

  it('rejects oversized declared responses before reading the body', async () => {
    const cancel = jest.fn();
    global.fetch = jest.fn().mockResolvedValue({
      headers: new Headers({ 'content-length': '20000001' }),
      body: { cancel, getReader: jest.fn() },
    }) as any;
    process.env.BANKING_MAX_RESPONSE_BYTES = '20000000';
    try {
      await expect(provider.getAccounts('customer-1')).rejects.toThrow('response exceeded the configured size limit');
      expect(cancel).toHaveBeenCalled();
      expect((global.fetch as jest.Mock).mock.calls[0][1]).toMatchObject({ redirect: 'error' });
    } finally {
      delete process.env.BANKING_MAX_RESPONSE_BYTES;
    }
  });

  it('rejects IP-literal Banking hosts even if an operator lists them in the allowlist', async () => {
    process.env.BANKING_BASE_URL = 'https://10.0.0.5/core';
    process.env.BANKING_ALLOWED_HOSTS = '10.0.0.5';
    global.fetch = jest.fn() as any;
    await expect(provider.getAccounts('customer-1')).rejects.toThrow('allowlisted DNS hostname');
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
