import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { DatabaseService } from './database.service';
import { BankingProviderFactory, type BankingCustomer } from './banking.provider';

const STATUS_TRANSITIONS: Record<string, string[]> = {
  INTERACTION: ['OPEN', 'IN_PROGRESS', 'COMPLETED'],
  SERVICE_REQUEST: ['DRAFT', 'SUBMITTED', 'PENDING_VALIDATION', 'PENDING_APPROVAL', 'APPROVED', 'IN_FULFILLMENT', 'PENDING_CUSTOMER', 'PENDING_BANKING_SYSTEM', 'RETURNED_FOR_CORRECTION', 'REJECTED', 'FAILED', 'REQUIRES_RECONCILIATION', 'COMPLETED', 'CLOSED', 'CANCELLED'],
  CASE: ['NEW', 'ASSIGNED', 'IN_PROGRESS', 'PENDING_CUSTOMER', 'PENDING_INTERNAL_TEAM', 'PENDING_EXTERNAL_SYSTEM', 'ESCALATED', 'REOPENED', 'RESOLVED', 'CLOSED', 'CANCELLED'],
};
const VALID_TRANSITIONS: Record<string, Record<string, string[]>> = {
  INTERACTION: { OPEN: ['IN_PROGRESS', 'COMPLETED'], IN_PROGRESS: ['COMPLETED'], COMPLETED: [] },
  SERVICE_REQUEST: {
    DRAFT: ['SUBMITTED', 'CANCELLED'], SUBMITTED: ['PENDING_VALIDATION', 'PENDING_APPROVAL', 'RETURNED_FOR_CORRECTION', 'CANCELLED'],
    PENDING_VALIDATION: ['PENDING_APPROVAL', 'RETURNED_FOR_CORRECTION', 'REJECTED', 'CANCELLED'],
    PENDING_APPROVAL: ['APPROVED', 'REJECTED', 'RETURNED_FOR_CORRECTION', 'CANCELLED'], APPROVED: ['IN_FULFILLMENT', 'CANCELLED'],
    IN_FULFILLMENT: ['PENDING_CUSTOMER', 'PENDING_BANKING_SYSTEM', 'FAILED', 'REQUIRES_RECONCILIATION', 'COMPLETED'],
    PENDING_CUSTOMER: ['IN_FULFILLMENT', 'CANCELLED'], PENDING_BANKING_SYSTEM: ['IN_FULFILLMENT', 'COMPLETED', 'FAILED', 'REQUIRES_RECONCILIATION'],
    RETURNED_FOR_CORRECTION: ['DRAFT', 'SUBMITTED', 'CANCELLED'], FAILED: ['IN_FULFILLMENT', 'REQUIRES_RECONCILIATION'],
    REQUIRES_RECONCILIATION: ['IN_FULFILLMENT', 'COMPLETED', 'FAILED'], COMPLETED: ['CLOSED'], REJECTED: ['CLOSED'], CLOSED: [], CANCELLED: [],
  },
  CASE: { NEW: ['ASSIGNED', 'IN_PROGRESS', 'CANCELLED'], ASSIGNED: ['IN_PROGRESS', 'PENDING_CUSTOMER', 'PENDING_INTERNAL_TEAM', 'ESCALATED', 'CANCELLED'], IN_PROGRESS: ['PENDING_CUSTOMER', 'PENDING_INTERNAL_TEAM', 'PENDING_EXTERNAL_SYSTEM', 'ESCALATED', 'RESOLVED', 'CANCELLED'], PENDING_CUSTOMER: ['IN_PROGRESS', 'ESCALATED'], PENDING_INTERNAL_TEAM: ['IN_PROGRESS', 'ESCALATED'], PENDING_EXTERNAL_SYSTEM: ['IN_PROGRESS', 'ESCALATED'], ESCALATED: ['IN_PROGRESS', 'PENDING_CUSTOMER', 'RESOLVED'], RESOLVED: ['CLOSED', 'REOPENED'], REOPENED: ['ASSIGNED', 'IN_PROGRESS'], CLOSED: ['REOPENED'], CANCELLED: [] },
};
const permissionMap: Record<string, string> = {
  ADMIN: '*', SUPERVISOR: 'ticket.view,ticket.create,ticket.update,ticket.assign,customer.search,customer.view,approval.view,approval.approve,approval.reject,workflow.view,workflow.edit,workflow.publish,workflow.execute,task.view,task.complete',
  AGENT: 'ticket.view,ticket.create,ticket.update,customer.search,customer.view,workflow.view,task.view,task.complete', AUDITOR: 'ticket.view,customer.search,customer.view,audit.view,workflow.view',
};
const sessionPepper = () => process.env.SESSION_SECRET || 'local-development-only-session-pepper';
const hashSessionToken = (token: string) => createHmac('sha256', sessionPepper()).update(token).digest('hex');
const keyedDigest = (value: string) => createHmac('sha256', sessionPepper()).update(value).digest('hex');
const normalize = (value: unknown) => String(value ?? '').normalize('NFKC').trim().toLocaleLowerCase();
const mask = (value: unknown) => { const raw = String(value ?? ''); return raw.length <= 4 ? '••••' : `${'•'.repeat(Math.min(8, raw.length - 4))}${raw.slice(-4)}`; };

@Injectable()
export class AppService {
  constructor(private readonly db: DatabaseService, private readonly bankingFactory: BankingProviderFactory) {}
  private dummyPasswordHash?: Promise<string>;
  get provider() { return this.bankingFactory.provider; }

  async bootstrapStatus() {
    const [ticketCount, users, pendingApprovals, banking] = await Promise.all([
      this.db.ticket.count(), this.db.user.count(), this.db.approvalTask.count({ where: { status: 'PENDING' } }), this.db.bankingConnection.findFirst(),
    ]);
    return { service: 'MFEC Banking CRM', environment: process.env.NODE_ENV || 'development', provider: this.bankingFactory.providerName,
      bankingConfigured: Boolean(process.env.BANKING_BASE_URL), writeOperationsEnabled: false, ticketCount, userCount: users,
      pendingApprovals, bankingConnection: banking ? { name: banking.name, providerType: banking.providerType, lastSuccessAt: banking.lastSuccessAt, lastError: banking.lastError } : null };
  }

  async login(username: string, password: string, clientAddress = 'unknown') {
    await this.ensureBootstrapAdmin();
    const now = new Date();
    await this.db.session.deleteMany({ where: { expiresAt: { lte: now } } });
    await this.db.authLoginAttempt.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000) } } });
    const safeUsername = String(username || '').trim().toLowerCase().slice(0, 255);
    const usernameHash = keyedDigest(`username:${safeUsername}`);
    const ipHash = keyedDigest(`ip:${String(clientAddress || 'unknown').slice(0, 128)}`);
    const windowStart = new Date(now.getTime() - 15 * 60 * 1000);
    const [accountFailures, addressFailures] = await Promise.all([
      this.db.authLoginAttempt.count({ where: { usernameHash, success: false, createdAt: { gte: windowStart } } }),
      this.db.authLoginAttempt.count({ where: { ipHash, success: false, createdAt: { gte: windowStart } } }),
    ]);
    if (accountFailures >= 5 || addressFailures >= 60) throw new HttpException('Too many login attempts. Try again later.', HttpStatus.TOO_MANY_REQUESTS);
    if (String(password || '').length > 1024) {
      await this.db.authLoginAttempt.create({ data: { usernameHash, ipHash, success: false } });
      throw new UnauthorizedException('Invalid username or password');
    }
    const user = await this.db.user.findUnique({ where: { username: safeUsername }, include: { roles: { include: { role: true } } } });
    this.dummyPasswordHash ||= bcrypt.hash(randomBytes(48).toString('base64url'), 12);
    const passwordOk = await bcrypt.compare(String(password || ''), user?.passwordHash || await this.dummyPasswordHash);
    if (!user?.active || !passwordOk) {
      await this.db.authLoginAttempt.create({ data: { usernameHash, ipHash, success: false } });
      throw new UnauthorizedException('Invalid username or password');
    }
    const rawToken = randomBytes(32).toString('base64url');
    await this.db.session.create({ data: { tokenHash: hashSessionToken(rawToken), userId: user.id, expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000) } });
    await this.db.authLoginAttempt.create({ data: { usernameHash, ipHash, success: true } });
    return { token: rawToken, expiresIn: 28800, user: { id: user.id, username: user.username, displayName: user.displayName, roles: user.roles.map(x => x.role.code) } };
  }

  async ensureBootstrapAdmin() {
    if (await this.db.user.count()) return;
    const password = process.env.CRM_ADMIN_PASSWORD;
    if (!password || password.length < 14 || password.startsWith('Change-this')) return;
    const role = await this.db.role.upsert({ where: { code: 'ADMIN' }, update: {}, create: { code: 'ADMIN', name: 'System Administrator' } });
    const user = await this.db.user.create({ data: { username: 'admin', displayName: 'CRM Administrator', passwordHash: await bcrypt.hash(password, 12) } });
    await this.db.userRole.create({ data: { userId: user.id, roleId: role.id } });
  }

  async authenticate(token?: string) {
    if (!token) throw new UnauthorizedException('CRM session required');
    const tokenHash = hashSessionToken(token);
    const session = await this.db.session.findUnique({ where: { tokenHash }, include: { user: { include: { roles: { include: { role: true } } } } } });
    if (!session || session.expiresAt <= new Date() || !session.user.active) {
      if (session) await this.db.session.deleteMany({ where: { tokenHash } });
      throw new UnauthorizedException('CRM session expired');
    }
    return { id: session.user.id, username: session.user.username, displayName: session.user.displayName, roles: session.user.roles.map(x => x.role.code) };
  }
  async logout(token?: string) { if (token) await this.db.session.deleteMany({ where: { tokenHash: hashSessionToken(token) } }); return { ok: true }; }
  can(user: { roles: string[] }, permission: string) { return user.roles.includes('ADMIN') || user.roles.some(role => permissionMap[role] === '*' || (permissionMap[role] || '').split(',').includes(permission)); }

  async searchCustomers(q: string, page = 1, pageSize = 20, product = 'ALL') {
    if (!q.trim()) throw new BadRequestException('Enter a customer reference, CIF, name or National ID to search');
    const result = await this.provider.searchCustomers({ q, page, pageSize, product });
    const normalized = normalize(q);
    const items = result.items.map(customer => {
      const matchFields: string[] = [];
      if (normalize(customer.id) === normalized) matchFields.push('BANKING_CUSTOMER_ID');
      if (normalize(customer.cif) === normalized) matchFields.push('CIF');
      return { ...this.safeCustomer(customer), exactMatch: matchFields.length > 0, exactMatchFields: matchFields };
    });
    return { ...result, items, resolutionGuidance: 'Partial matches are candidates only. Select a customer explicitly; matching CIF/customer ID/National ID is exact after normalization.' };
  }

  async linkCustomer(user: { id: string }, bankingCustomerId: string) {
    const customer = await this.provider.getCustomer(bankingCustomerId);
    if (!customer?.id || !customer?.cif) throw new BadRequestException('Banking customer response did not include both customer ID and CIF');
    const current = await this.db.customerReference.findFirst({ where: { sourceSystem: 'BANK_OF_MFEC', OR: [{ bankingCustomerId: customer.id }, { cifId: customer.cif }] } });
    if (current && (current.bankingCustomerId !== customer.id || current.cifId !== customer.cif)) throw new ConflictException('Banking customer identity changed; existing CRM tickets were not relinked. Reconciliation is required.');
    const reference = await this.db.customerReference.upsert({ where: { sourceSystem_bankingCustomerId: { sourceSystem: 'BANK_OF_MFEC', bankingCustomerId: customer.id } }, create: { sourceSystem: 'BANK_OF_MFEC', bankingCustomerId: customer.id, cifId: customer.cif, lastSyncedAt: new Date() }, update: { lastSyncedAt: new Date(), referenceStatus: 'ACTIVE' } });
    await this.db.auditLog.create({ data: { actorId: user.id, action: 'BANKING_CUSTOMER_LINKED', resourceType: 'CustomerReference', resourceId: reference.id, details: { sourceSystem: reference.sourceSystem, bankingCustomerId: reference.bankingCustomerId, cifId: reference.cifId } } });
    return { reference, customer: this.safeCustomer(customer) };
  }

  private safeCustomer(customer: BankingCustomer) {
    const safe: Record<string, unknown> = { id: customer.id, cif: customer.cif, thaiName: customer.thaiName, englishName: customer.englishName, segment: customer.segment, kycStatus: customer.kycStatus, vip: customer.vip, risk: customer.risk, preferredLanguage: customer.preferredLanguage };
    if (customer.idNumber) safe.idNumber = mask(customer.idNumber);
    if (customer.mobile) safe.mobile = mask(customer.mobile);
    if (customer.email) safe.email = this.maskEmail(customer.email);
    return safe;
  }
  private maskEmail(value: unknown) {
    const [name, domain] = String(value ?? '').split('@');
    return domain ? `${name.slice(0, 1)}•••@${domain}` : '••••';
  }
  private safeBanking(value: any): any {
    if (Array.isArray(value)) return value.map(item => this.safeBanking(item));
    if (!value || typeof value !== 'object') return value;
    const output: Record<string, any> = {};
    for (const [key, child] of Object.entries(value)) {
      const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (['id','customerid','bankingcustomerid','cif','cifid','accountid','cardid','loanid'].includes(normalizedKey)) { output[key] = typeof child === 'string' || typeof child === 'number' ? `ref-${createHmac('sha256', sessionPepper()).update(String(child)).digest('hex').slice(0, 12)}` : this.safeBanking(child); continue; }
      if (['syntheticid', 'password', 'passwordhash', 'temporarypassword', 'cvv', 'pin', 'securitycode', 'nationalid', 'idnumber', 'pan', 'cardnumber', 'creditcardnumber', 'primaryaccountnumber', 'trackdata', 'magneticstripedata', 'accesstoken', 'refreshtoken', 'authorization', 'apikey', 'sessiontoken'].includes(normalizedKey)) {
        if (['idnumber','nationalid','pan','cardnumber','creditcardnumber','primaryaccountnumber'].includes(normalizedKey)) output[key] = mask(child);
        continue;
      }
      if (['mobile', 'phone', 'phonenumber'].includes(normalizedKey)) { output[key] = mask(child); continue; }
      if (['email', 'emailaddress'].includes(normalizedKey)) { output[key] = this.maskEmail(child); continue; }
      if (normalizedKey.includes('accountnumber') || normalizedKey === 'accountno' || (normalizedKey === 'account' && (typeof child === 'string' || typeof child === 'number'))) { if (typeof child === 'string' || typeof child === 'number') output[key] = mask(child); continue; }
      output[key] = this.safeBanking(child);
    }
    return output;
  }

  async getCustomer360(bankingCustomerId: string) {
    if (!bankingCustomerId?.trim()) throw new BadRequestException('Banking customer ID is required');
    const reference = await this.db.customerReference.findFirst({ where: { sourceSystem: 'BANK_OF_MFEC', bankingCustomerId } });
    if (!reference) throw new NotFoundException('Customer must be explicitly selected and linked before opening Customer 360');
    const banking = await this.provider.getCustomer360(bankingCustomerId);
    const linked = reference;
    const tickets = await this.db.ticket.findMany({ where: { customerReferenceId: linked.id }, include: { interaction: true, serviceRequest: true, caseRecord: true, assignments: true }, orderBy: { createdAt: 'desc' }, take: 50 });
    return { source: 'BANK_OF_MFEC', fetchedAt: new Date().toISOString(), banking: this.safeBanking(banking), customerReference: linked, crm: { tickets } };
  }

  private async nextTicketNumber(prefix: string) {
    const year = new Date().getUTCFullYear();
    const code = `${prefix}-${year}`;
    const sequence = await this.db.sequence.upsert({ where: { code }, create: { code, value: 1 }, update: { value: { increment: 1 } } });
    return `${code}-${String(sequence.value).padStart(6, '0')}`;
  }

  async createTicket(user: { id: string; username: string; displayName?: string }, input: any) {
    const types: Record<string, { prefix: string; initial: string }> = { INTERACTION: { prefix: 'INT', initial: 'OPEN' }, SERVICE_REQUEST: { prefix: 'SR', initial: 'DRAFT' }, CASE: { prefix: 'CASE', initial: 'NEW' } };
    const kind = String(input.type || '').toUpperCase();
    const config = types[kind];
    if (!config) throw new BadRequestException('Ticket type must be INTERACTION, SERVICE_REQUEST, or CASE');
    if (!String(input.subject || '').trim()) throw new BadRequestException('Ticket subject is required');
    if (input.customerReferenceId) await this.db.customerReference.findUniqueOrThrow({ where: { id: input.customerReferenceId } });
    const id = randomUUID();
    return this.db.$transaction(async tx => {
      const year = new Date().getUTCFullYear();
      const code = `${config.prefix}-${year}`;
      const sequence = await tx.sequence.upsert({ where: { code }, create: { code, value: 1 }, update: { value: { increment: 1 } } });
      const number = `${code}-${String(sequence.value).padStart(6, '0')}`;
      const ticket = await tx.ticket.create({ data: { id, number, type: kind, status: config.initial, subject: String(input.subject).trim(), description: input.description ? String(input.description) : undefined, priority: input.priority || 'NORMAL', customerReferenceId: input.customerReferenceId || undefined, createdById: user.id,
        ...(kind === 'INTERACTION' ? { interaction: { create: { channel: input.channel || 'PHONE', direction: input.direction || 'INBOUND', contactReason: input.contactReason, summary: input.summary, agentName: user.displayName, sourcePlatform: input.sourcePlatform, conversationId: input.conversationId } } } : {}),
        ...(kind === 'SERVICE_REQUEST' ? { serviceRequest: { create: { serviceCode: String(input.serviceCode || 'GENERAL'), requestData: input.requestData || {}, approvalStatus: 'PENDING', fulfillmentStatus: 'NOT_STARTED' } } } : {}),
        ...(kind === 'CASE' ? { caseRecord: { create: { category: input.category || 'GENERAL', severity: input.severity || 'NORMAL', transactionRef: input.transactionRef || undefined } } } : {}),
        activities: { create: { actorId: user.id, action: 'TICKET_CREATED', details: { type: kind } } },
      }, include: { interaction: true, serviceRequest: true, caseRecord: true } });
      await tx.auditLog.create({ data: { actorId: user.id, action: 'TICKET_CREATED', resourceType: 'Ticket', resourceId: id, correlationId: input.correlationId, details: { number, type: kind } } });
      return ticket;
    });
  }

  async listTickets(query: { type?: string; status?: string; search?: string; page?: number; pageSize?: number }) {
    const page = Math.max(1, query.page || 1), pageSize = Math.max(1, Math.min(100, query.pageSize || 20));
    const where: any = { ...(query.type ? { type: query.type.toUpperCase() } : {}), ...(query.status ? { status: query.status.toUpperCase() } : {}), ...(query.search ? { OR: [{ number: { contains: query.search } }, { subject: { contains: query.search } }] } : {}) };
    const [items, total] = await Promise.all([this.db.ticket.findMany({ where, include: { interaction: true, serviceRequest: true, caseRecord: true, customerReference: true, assignments: { include: { user: { select: { displayName: true } } }, orderBy: { assignedAt: 'desc' }, take: 1 } }, orderBy: { updatedAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }), this.db.ticket.count({ where })]);
    return { items, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
  }

  async ticketDetail(id: string) {
    return this.db.ticket.findUniqueOrThrow({ where: { id }, include: { interaction: true, serviceRequest: true, caseRecord: true, customerReference: true, assignments: { include: { user: { select: { id: true, username: true, displayName: true } } }, orderBy: { assignedAt: 'desc' } }, activities: { orderBy: { createdAt: 'asc' } } } });
  }

  async transitionTicket(user: { id: string; username: string }, id: string, status: string, comment?: string) {
    const ticket = await this.db.ticket.findUnique({ where: { id }, include: { serviceRequest: true } });
    if (!ticket) throw new NotFoundException('Ticket was not found');
    const next = status.toUpperCase();
    if (!STATUS_TRANSITIONS[ticket.type]?.includes(next)) throw new BadRequestException(`Unsupported ${ticket.type} status`);
    if (ticket.type === 'SERVICE_REQUEST' && ['APPROVED', 'REJECTED', 'RETURNED_FOR_CORRECTION'].includes(next)) throw new BadRequestException('Approval decisions must be made through the approval inbox');
    if (!VALID_TRANSITIONS[ticket.type]?.[ticket.status]?.includes(next)) throw new ConflictException(`Invalid ticket transition: ${ticket.status} → ${next}`);
    const terminal = ['COMPLETED', 'CLOSED', 'RESOLVED', 'REJECTED', 'CANCELLED'];
    if (terminal.includes(ticket.status) && next !== 'REOPENED') throw new ConflictException('Terminal ticket must be reopened before it can transition');
    const updated = await this.db.$transaction(async tx => {
      const row = await tx.ticket.update({ where: { id }, data: { status: next } });
      if (row.type === 'SERVICE_REQUEST' && row.status === 'PENDING_APPROVAL') await tx.serviceRequest.update({ where: { ticketId: row.id }, data: { approvalStatus: 'PENDING' } });
      await tx.ticketActivity.create({ data: { ticketId: id, actorId: user.id, action: 'STATUS_CHANGED', details: { from: ticket.status, to: next, comment } } });
      await tx.auditLog.create({ data: { actorId: user.id, action: 'TICKET_STATUS_CHANGED', resourceType: 'Ticket', resourceId: id, details: { from: ticket.status, to: next } } });
      return row;
    });
    return updated;
  }

  async assignTicket(user: { id: string }, ticketId: string, userId?: string, team?: string) {
    await this.db.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    if (!userId && !team) throw new BadRequestException('An assignee or team is required');
    if (userId) await this.db.user.findUniqueOrThrow({ where: { id: userId } });
    return this.db.$transaction(async tx => {
      const assignment = await tx.ticketAssignment.create({ data: { ticketId, userId, team, assignedBy: user.id } });
      await tx.ticketActivity.create({ data: { ticketId, actorId: user.id, action: 'TICKET_ASSIGNED', details: { userId, team } } });
      return assignment;
    });
  }

  async catalog() { return this.db.serviceCatalogItem.findMany({ where: { active: true }, orderBy: { code: 'asc' } }); }

  async createApproval(user: { id: string }, ticketId: string, role: string) {
    if (!['SUPERVISOR','ADMIN'].includes(role)) throw new BadRequestException('Approval role must be SUPERVISOR or ADMIN');
    const ticket = await this.db.ticket.findUniqueOrThrow({ where: { id: ticketId }, include: { serviceRequest: true } });
    if (ticket.type !== 'SERVICE_REQUEST' || ticket.status !== 'PENDING_APPROVAL') throw new ConflictException('Only requests pending approval can be queued for approval');
    const snapshot = { number: ticket.number, subject: ticket.subject, priority: ticket.priority, service: ticket.serviceRequest?.serviceCode, requestData: ticket.serviceRequest?.requestData };
    const snapshotHash = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
    return this.db.$transaction(async tx => {
      const current = await tx.ticket.updateMany({ where: { id: ticket.id, status: 'PENDING_APPROVAL' }, data: {} });
      if (!current.count) throw new ConflictException('Service request changed before approval could be queued');
      const pending = await tx.approvalTask.findFirst({ where: { instanceId: `manual:${ticket.id}`, status: 'PENDING' } });
      if (pending) throw new ConflictException('This service request already has a pending approval');
      const approval = await tx.approvalTask.create({ data: { instanceId: `manual:${ticket.id}`, ticketId: ticket.id, snapshot, snapshotHash, assignedRole: role, status: 'PENDING' } });
      await tx.serviceRequest.update({ where: { ticketId: ticket.id }, data: { approvalStatus: 'PENDING' } });
      await tx.ticketActivity.create({ data: { ticketId: ticket.id, actorId: user.id, action: 'APPROVAL_QUEUED', details: { approvalId: approval.id, assignedRole: role } } });
      await tx.auditLog.create({ data: { actorId: user.id, action: 'APPROVAL_QUEUED', resourceType: 'ApprovalTask', resourceId: approval.id, details: { ticketId: ticket.id, assignedRole: role, snapshotHash } } });
      return approval;
    });
  }
  async decideApproval(user: { id: string }, approvalId: string, decision: string, comment: string) {
    if (String(comment || '').length > 2000) throw new BadRequestException('Approval comment must be 2000 characters or fewer');
    const approval = await this.db.approvalTask.findUnique({ where: { id: approvalId } });
    if (!approval || approval.status !== 'PENDING') throw new ConflictException('Approval is no longer pending');
    const approver = await this.db.user.findUnique({ where: { id: user.id }, include: { roles: { include: { role: true } } } });
    if (approval.assignedRole && !approver?.roles.some(item => item.role.code === approval.assignedRole) && !approver?.roles.some(item => item.role.code === 'ADMIN')) throw new UnauthorizedException(`Approval requires role ${approval.assignedRole}`);
    if (!['APPROVED', 'REJECTED', 'RETURNED'].includes(decision)) throw new BadRequestException('Decision must be APPROVED, REJECTED, or RETURNED');
    const currentTicket = approval.ticketId ? await this.db.ticket.findUnique({ where: { id: approval.ticketId }, include: { serviceRequest: true } }) : null;
    if (currentTicket?.createdById === user.id) throw new UnauthorizedException('Maker-checker separation: request creator cannot decide its approval');
    const currentSnapshot = currentTicket ? { number: currentTicket.number, subject: currentTicket.subject, priority: currentTicket.priority, service: currentTicket.serviceRequest?.serviceCode, requestData: currentTicket.serviceRequest?.requestData } : null;
    const currentHash = createHash('sha256').update(JSON.stringify(currentSnapshot)).digest('hex');
    if (!currentTicket || currentHash !== approval.snapshotHash) throw new ConflictException('Approval snapshot is stale; material changes require a new approval');
    if (approval.instanceId && !approval.instanceId.startsWith('manual:') && !(await this.db.workflowInstance.findUnique({ where: { id: approval.instanceId }, select: { status: true } }))?.status.match(/^WAITING_APPROVAL$/)) throw new ConflictException('Workflow approval is no longer waiting for a reviewer');
    return this.db.$transaction(async tx => {
      const claimApproval = await tx.approvalTask.updateMany({ where: { id: approval.id, status: 'PENDING' }, data: { status: decision, decision, decidedBy: user.id, decidedAt: new Date(), comment: comment.slice(0, 2000) } });
      if (!claimApproval.count) throw new ConflictException('Approval was already decided by another reviewer');
      const result = await tx.approvalTask.findUniqueOrThrow({ where: { id: approval.id } });
      if (currentTicket && approval.instanceId.startsWith('manual:')) {
        const nextStatus = decision === 'APPROVED' ? 'APPROVED' : decision === 'REJECTED' ? 'REJECTED' : 'RETURNED_FOR_CORRECTION';
        const ticketUpdated = await tx.ticket.updateMany({ where: { id: currentTicket.id, status: 'PENDING_APPROVAL' }, data: { status: nextStatus } });
        if (!ticketUpdated.count) throw new ConflictException('Service request changed while the approval decision was being recorded');
        const approvalStatus = decision === 'RETURNED' ? 'RETURNED' : decision;
        await tx.serviceRequest.update({ where: { ticketId: currentTicket.id }, data: { approvalStatus } });
      }
      if (currentTicket) await tx.ticketActivity.create({ data: { ticketId: currentTicket.id, actorId: user.id, action: 'APPROVAL_DECIDED', details: { decision, approvalId, workflowApproval: !approval.instanceId.startsWith('manual:') } } });
      await tx.auditLog.create({ data: { actorId: user.id, action: 'APPROVAL_DECIDED', resourceType: 'ApprovalTask', resourceId: approval.id, details: { decision, snapshotHash: approval.snapshotHash } } });
      if (approval.instanceId && !approval.instanceId.startsWith('manual:')) {
        const resumed = await tx.workflowInstance.updateMany({ where: { id: approval.instanceId, status: 'WAITING_APPROVAL' }, data: { status: 'RUNNING' } });
        if (!resumed.count) throw new ConflictException('Workflow approval wait has already resumed');
        await tx.backgroundJob.create({ data: { type: 'WORKFLOW_STEP', payload: { instanceId: approval.instanceId } } });
      }
      return result;
    });
  }
  async approvals(user: { id: string; roles: string[] }) {
    const roleCodes = user.roles;
    const rows = await this.db.approvalTask.findMany({ where: { status: 'PENDING', ...(user.roles.includes('ADMIN') ? {} : { OR: [{ assignedRole: null }, { assignedRole: { in: roleCodes } }] }) }, orderBy: { createdAt: 'asc' } });
    return rows;
  }
  async queueApproval(user: { id: string }, ticketId: string, assignedRole = 'SUPERVISOR') {
    return this.createApproval(user, ticketId, assignedRole);
  }

  async addActivity(user: { id: string }, ticketId: string, action: string, details?: unknown) {
    await this.db.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    return this.db.ticketActivity.create({ data: { ticketId, actorId: user.id, action, details: details as any } });
  }
  async reports() {
    const groups = await this.db.ticket.groupBy({ by: ['type', 'status'], _count: { _all: true } });
    return { ticketGroups: groups, total: await this.db.ticket.count(), pendingApprovals: await this.db.approvalTask.count({ where: { status: 'PENDING' } }), integration: { provider: this.bankingFactory.providerName, writeOperationsEnabled: false } };
  }

  async createInteractionFromGenesys(body: any) {
    const systemUser = await this.db.user.findUnique({ where: { username: 'genesys-integration' } });
    if (!systemUser?.active) throw new UnauthorizedException('CRM has no configured Genesys integration actor');
    return this.createTicket({ id: systemUser.id, username: systemUser.username, displayName: systemUser.displayName }, { ...body, type: 'INTERACTION', sourcePlatform: 'GENESYS' });
  }
  redactIdentity(input: { nationalId?: string; mobile?: string }) { return { nationalId: input.nationalId ? mask(input.nationalId) : undefined, mobile: input.mobile ? mask(input.mobile) : undefined }; }
}
