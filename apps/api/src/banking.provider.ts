import { BadGatewayException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService } from './database.service';
import { createHash, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';

export type CustomerSearchCriteria = { q: string; product?: string; page?: number; pageSize?: number };
export type BankingCustomer = {
  id: string; cif: string; thaiName?: string; englishName?: string; segment?: string;
  kycStatus?: string; vip?: boolean; mobile?: string; email?: string; risk?: string;
  [key: string]: unknown;
};
export type CustomerSearchResult = { items: BankingCustomer[]; total: number; page: number; pageSize: number; totalPages: number; source: string };
export type Customer360 = Record<string, unknown>;

export interface BankingProvider {
  searchCustomers(input: CustomerSearchCriteria): Promise<CustomerSearchResult>;
  getCustomer(bankingCustomerId: string): Promise<BankingCustomer>;
  getCustomer360(bankingCustomerId: string): Promise<Customer360>;
  getAccounts(bankingCustomerId: string): Promise<unknown[]>;
  getCards(bankingCustomerId: string): Promise<unknown[]>;
  getLoans(bankingCustomerId: string): Promise<unknown[]>;
  getCardStatements(cardId: string, cycle?: string): Promise<unknown[]>;
  getCardTransactions(cardId: string, from?: string, to?: string): Promise<unknown[]>;
  verifyIdentity(input: { nationalId: string; mobile: string }): Promise<unknown>;
}

const normalize = (value: unknown) => String(value ?? '').normalize('NFKC').replace(/[\s()-]/g, '').toLocaleLowerCase();
const digits = (value: unknown) => String(value ?? '').replace(/\D/g, '');

@Injectable()
export class BankOfMFECProvider implements BankingProvider {
  private readonly logger = new Logger(BankOfMFECProvider.name);
  constructor(private readonly db: DatabaseService) {}

  private async request<T>(method: string, path: string, query?: Record<string, string | number | undefined>, body?: unknown, auth: 'API_KEY' | 'BASIC' = 'API_KEY'): Promise<T> {
    const base = (process.env.BANKING_BASE_URL || '').trim();
    if (!base) throw new ServiceUnavailableException('Banking API base URL is not configured');
    let parsed: URL;
    try { parsed = new URL(base); } catch { throw new ServiceUnavailableException('Banking API base URL is invalid'); }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new ServiceUnavailableException('Banking API base URL cannot contain credentials, query, or fragment data');
    const allowlist = (process.env.BANKING_ALLOWED_HOSTS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
    const hostname = parsed.hostname.toLowerCase();
    const localDev = process.env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1', '::1'].includes(hostname);
    if (isIP(hostname) && !localDev) throw new ServiceUnavailableException('Banking API destination must use an allowlisted DNS hostname, not an IP literal');
    if (parsed.protocol !== 'https:' && !localDev) throw new ServiceUnavailableException('Banking destination must use HTTPS');
    if (!localDev && (!allowlist.length || !allowlist.includes(hostname))) throw new ServiceUnavailableException('Banking API host is not in the outbound allowlist');
    const cleanPath = path.replace(/^\/+/, '');
    const url = new URL(cleanPath, base.endsWith('/') ? base : `${base}/`);
    if (url.origin !== parsed.origin || !url.pathname.startsWith(parsed.pathname.endsWith('/') ? parsed.pathname : `${parsed.pathname}/`)) throw new ServiceUnavailableException('Banking request path escapes the configured API base path');
    for (const [key, value] of Object.entries(query || {})) if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
    const correlationId = randomUUID();
    const headers: Record<string, string> = { Accept: 'application/json', 'X-Correlation-ID': correlationId };
    const key = process.env.BANKING_API_KEY;
    if (auth === 'API_KEY' && key) headers['X-API-Key'] = key;
    if (auth === 'BASIC') {
      const username = process.env.BANKING_BASIC_USERNAME;
      const password = process.env.BANKING_BASIC_PASSWORD;
      if (!username || !password) throw new ServiceUnavailableException('The credit-card compatibility authentication profile is not configured');
      headers.Authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const started = Date.now();
    let response: Response;
    try {
      response = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(Number(process.env.BANKING_TIMEOUT_MS || 10000)) });
    } catch (error) {
      await this.record(method, path, null, Date.now() - started, false, 'NETWORK_ERROR', correlationId);
      this.logger.warn(`Banking request failed (${method} ${this.safePath(path)}): ${error instanceof Error ? error.name : 'unknown'}`);
      throw new BadGatewayException('Banking system is unavailable');
    }
    const configuredLimit = Number(process.env.BANKING_MAX_RESPONSE_BYTES || 2_000_000);
    const maxResponseBytes = Number.isSafeInteger(configuredLimit) && configuredLimit > 0 ? Math.min(configuredLimit, 20_000_000) : 2_000_000;
    let raw: string;
    try { raw = await this.readBoundedBody(response, maxResponseBytes); }
    catch (error) {
      await this.record(method, path, response.status, Date.now() - started, false, error instanceof BadGatewayException ? 'RESPONSE_TOO_LARGE' : 'RESPONSE_READ_ERROR', correlationId);
      if (error instanceof BadGatewayException) throw error;
      throw new BadGatewayException('Banking response could not be read');
    }
    let parsedBody: unknown;
    try { parsedBody = raw ? JSON.parse(raw) : {}; } catch { parsedBody = { message: 'Banking returned a non-JSON response' }; }
    await this.record(method, path, response.status, Date.now() - started, response.ok, response.ok ? undefined : `HTTP_${response.status}`, correlationId);
    if (!response.ok) throw new BadGatewayException({ message: 'Banking request failed', bankingStatus: response.status });
    return parsedBody as T;
  }

  private async readBoundedBody(response: Response, maxBytes: number) {
    const declaredLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await response.body?.cancel();
      throw new BadGatewayException('Banking response exceeded the configured size limit');
    }
    if (!response.body) return '';
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel();
          throw new BadGatewayException('Banking response exceeded the configured size limit');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return new TextDecoder().decode(bytes);
  }

  private async record(method: string, path: string, statusCode: number | null, durationMs: number, success: boolean, errorCode?: string, correlationId?: string) {
    try {
      const safePath = this.safePath(path);
      await this.db.integrationLog.create({ data: { operation: `${method} ${safePath}`, method, path: safePath, statusCode: statusCode ?? undefined, durationMs, success, errorCode, correlationId } });
      if (success) await this.db.bankingConnection.updateMany({ data: { lastSuccessAt: new Date(), lastError: null } });
      else await this.db.bankingConnection.updateMany({ data: { lastError: errorCode || 'UNKNOWN' } });
    } catch { /* Integration diagnostics must not break an authorized read request. */ }
  }

  private safePath(path: string) {
    return path.replace(/\/(customers|cards)\/[^/?]+/g, '/$1/:id');
  }

  async searchCustomers(input: CustomerSearchCriteria): Promise<CustomerSearchResult> {
    const result = await this.request<any>('GET', '/api/customers/search', { q: input.q, product: input.product || 'ALL', page: input.page || 1, pageSize: input.pageSize || 20 });
    return { ...result, items: (result.items || []).map((item: BankingCustomer) => this.redactCustomer(item)), source: 'BANK_OF_MFEC' };
  }
  private redactCustomer(customer: BankingCustomer) {
    const safe: BankingCustomer = { id: customer.id, cif: customer.cif, thaiName: customer.thaiName, englishName: customer.englishName, segment: customer.segment, kycStatus: customer.kycStatus, vip: customer.vip, risk: customer.risk, email: this.maskEmail(customer.email), preferredLanguage: customer.preferredLanguage };
    if (customer.idNumber) safe.idNumber = String(customer.idNumber).length <= 4 ? '••••' : `••••••••${String(customer.idNumber).slice(-4)}`;
    if (customer.mobile) safe.mobile = String(customer.mobile).length <= 4 ? '••••' : `••••••••${String(customer.mobile).slice(-4)}`;
    return safe;
  }
  private maskEmail(value: unknown) { if (!value) return undefined; const [name, domain] = String(value).split('@'); return domain ? `${name.slice(0, 1)}•••@${domain}` : '••••'; }
  async getCustomer(id: string) { return this.redactCustomer(await this.request<BankingCustomer>('GET', `/api/customers/${encodeURIComponent(id)}`)); }
  async getCustomer360(id: string) { return this.request<Customer360>('GET', `/api/customers/${encodeURIComponent(id)}/360`); }
  async getAccounts(id: string) { return this.redactData(await this.request<unknown[]>('GET', `/api/customers/${encodeURIComponent(id)}/accounts`)); }
  async getCards(id: string) { return this.redactData(await this.request<unknown[]>('GET', `/api/customers/${encodeURIComponent(id)}/cards`)); }
  async getLoans(id: string) { return this.redactData(await this.request<unknown[]>('GET', `/api/customers/${encodeURIComponent(id)}/loans`)); }
  async getCardStatements(cardId: string, cycle?: string) { return this.redactData(await this.request<unknown[]>('GET', `/api/credit-card/cards/${encodeURIComponent(cardId)}/statements`, { cycle }, undefined, 'BASIC')); }
  async getCardTransactions(cardId: string, from?: string, to?: string) { return this.redactData(await this.request<unknown[]>('GET', `/api/credit-card/cards/${encodeURIComponent(cardId)}/transactions`, { from, to }, undefined, 'BASIC')); }
  verifyIdentity(input: { nationalId: string; mobile: string }) { return this.request('POST', '/api/credit-card/verify-identity', undefined, input, 'BASIC'); }
  private redactData<T>(value: T): T { return this.redactRecursive(value) as T; }
  private redactRecursive(value: any): any {
    if (Array.isArray(value)) return value.map(item => this.redactRecursive(item));
    if (!value || typeof value !== 'object') return value;
    const output: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (['id','customerid','bankingcustomerid','cif','cifid','accountid','cardid','loanid'].includes(normalized)) { output[key] = typeof child === 'string' || typeof child === 'number' ? `ref-${createHash('sha256').update(String(child)).digest('hex').slice(0, 12)}` : this.redactRecursive(child); continue; }
      if (['password','passwordhash','temporarypassword','cvv','pin','securitycode','trackdata','magneticstripedata','syntheticid','accesstoken','refreshtoken','authorization','apikey','sessiontoken','token','secret','clientsecret','sharedsecret','credential','credentials'].includes(normalized) || normalized.endsWith('token') || normalized.endsWith('secret')) continue;
      if (['nationalid','idnumber','pan','cardnumber','creditcardnumber','primaryaccountnumber','accountnumber','accountno'].includes(normalized) || (normalized === 'account' && (typeof child === 'string' || typeof child === 'number'))) { output[key] = String(child ?? '').length <= 4 ? '••••' : `••••••••${String(child).slice(-4)}`; continue; }
      if (['mobile','phone','phonenumber'].includes(normalized)) { output[key] = String(child ?? '').length <= 4 ? '••••' : `••••${String(child).slice(-4)}`; continue; }
      if (['email','emailaddress'].includes(normalized)) { const [name, domain] = String(child ?? '').split('@'); output[key] = domain ? `${name.slice(0, 1)}•••@${domain}` : '••••'; continue; }
      output[key] = this.redactRecursive(child);
    }
    return output;
  }
}

@Injectable()
export class MockBankingProvider implements BankingProvider {
  private customers: BankingCustomer[] = [
    { id: 'DEMO-CUST-001', cif: 'CIF-DEMO-0001', thaiName: 'สมชาย ใจดี', englishName: 'Somchai Jaidee', segment: 'AFFLUENT', kycStatus: 'VERIFIED', vip: true, mobile: '08XXXX1234', email: 's***@example.test', risk: 'LOW' },
    { id: 'DEMO-CUST-002', cif: 'CIF-DEMO-0002', thaiName: 'สุดา รักดี', englishName: 'Suda Rakdee', segment: 'MASS', kycStatus: 'VERIFIED', vip: false, mobile: '09XXXX4567', email: 's***@example.test', risk: 'LOW' },
  ];
  async searchCustomers(input: CustomerSearchCriteria): Promise<CustomerSearchResult> {
    const q = normalize(input.q);
    const all = this.customers.filter(c => !q || [c.id, c.cif, c.thaiName, c.englishName].some(x => normalize(x).includes(q)));
    const page = input.page || 1, pageSize = input.pageSize || 20;
    return { items: all.slice((page - 1) * pageSize, page * pageSize), total: all.length, page, pageSize, totalPages: Math.max(1, Math.ceil(all.length / pageSize)), source: 'MOCK' };
  }
  async getCustomer(id: string) { const item = this.customers.find(c => c.id === id); if (!item) throw new ServiceUnavailableException('Mock customer was not found'); return item; }
  async getCustomer360(id: string): Promise<Customer360> { const customer = await this.getCustomer(id); return { customer, kyc: { status: customer.kycStatus }, accounts: [], cards: [], loans: [], investments: [], mobileBanking: null, payments: [], fraudAlerts: [], offers: [] }; }
  async getAccounts() { return []; }
  async getCards() { return []; }
  async getLoans() { return []; }
  async getCardStatements() { return []; }
  async getCardTransactions() { return []; }
  async verifyIdentity(input: { nationalId: string; mobile: string }) { return { verified: false, customer: null, products: [], note: `Demo identity match disabled; supplied ID digits ${digits(input.nationalId).length} and phone digits ${digits(input.mobile).length} were not retained.` }; }
}

@Injectable()
export class BankingProviderFactory {
  constructor(private readonly live: BankOfMFECProvider, private readonly mock: MockBankingProvider) {}
  get provider(): BankingProvider { return process.env.BANKING_PROVIDER === 'BANK_OF_MFEC' && process.env.BANKING_BASE_URL ? this.live : this.mock; }
  get providerName() { return this.provider instanceof BankOfMFECProvider ? 'BANK_OF_MFEC' : 'MOCK'; }
}
