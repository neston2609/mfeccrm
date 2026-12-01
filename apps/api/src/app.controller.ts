import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Req, Res, UnauthorizedException, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AppService } from './app.service';
import { BankingProviderFactory } from './banking.provider';
import { WorkflowService } from './workflow.service';

type CurrentUser = { id: string; username: string; displayName: string; roles: string[] };
import { Injectable, CanActivate, ExecutionContext } from '@nestjs/common';
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly service: AppService) {}
  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<Request & { user?: CurrentUser }>();
    const token = request.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith('mfec_crm_session='))?.slice('mfec_crm_session='.length);
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      const csrfCookie = (request.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith('mfec_crm_csrf='))?.slice('mfec_crm_csrf='.length) || '';
      const csrfHeader = String(request.headers['x-csrf-token'] || '');
      if (!csrfCookie || !csrfHeader || csrfCookie.length !== csrfHeader.length || !timingSafeEqual(Buffer.from(csrfCookie), Buffer.from(csrfHeader))) throw new UnauthorizedException('Valid CSRF token required');
    }
    request.user = await this.service.authenticate(token);
    return true;
  }
}

const userOf = (req: Request & { user?: CurrentUser }) => req.user!;

@ApiTags('system')
@Controller('api')
export class AppController {
  constructor(private readonly service: AppService, private readonly banking: BankingProviderFactory, private readonly workflows: WorkflowService) {}

  @Get('health') health() { return { service: 'MFEC Banking CRM', status: 'ok' }; }
  @Post('auth/login') @HttpCode(200) async login(@Req() req: Request, @Body() body: { username: string; password: string }, @Res({ passthrough: true }) response: Response) {
    if (typeof body?.username !== 'string' || typeof body?.password !== 'string' || body.username.length > 255 || body.password.length > 1024) throw new UnauthorizedException('Invalid username or password');
    const result = await this.service.login(body.username, body.password, req.ip || req.socket.remoteAddress || 'unknown');
    const cookieOptions = { secure: process.env.NODE_ENV === 'production', sameSite: 'strict' as const, path: '/', domain: process.env.COOKIE_DOMAIN || undefined };
    response.cookie('mfec_crm_session', result.token, { ...cookieOptions, httpOnly: true, maxAge: 8 * 60 * 60 * 1000 });
    response.cookie('mfec_crm_csrf', randomBytes(24).toString('base64url'), { ...cookieOptions, httpOnly: false, maxAge: 8 * 60 * 60 * 1000 });
    return { user: result.user, expiresIn: result.expiresIn };
  }
  @Post('auth/logout') @UseGuards(AuthGuard) @ApiBearerAuth() async logout(@Req() req: Request, @Res({ passthrough: true }) response: Response) {
    const token = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith('mfec_crm_session='))?.slice('mfec_crm_session='.length);
    await this.service.logout(token); const cookieOptions = { secure: process.env.NODE_ENV === 'production', sameSite: 'strict' as const, path: '/', domain: process.env.COOKIE_DOMAIN || undefined }; response.clearCookie('mfec_crm_session', { ...cookieOptions, httpOnly: true }); response.clearCookie('mfec_crm_csrf', { ...cookieOptions, httpOnly: false }); return { ok: true };
  }
  @Get('auth/session') @UseGuards(AuthGuard) @ApiBearerAuth() session(@Req() req: Request & { user?: CurrentUser }) { return { user: userOf(req) }; }

  @ApiTags('customers')
  @Get('customers/search') @UseGuards(AuthGuard) @ApiBearerAuth()
  @ApiOperation({ summary: 'Search Banking customers; results remain explicit candidates until selected' })
  searchCustomers(@Req() req: Request & { user?: CurrentUser }, @Query('q') q = '', @Query('page') page = '1', @Query('pageSize') pageSize = '20', @Query('product') product = 'ALL') {
    if (!this.service.can(userOf(req), 'customer.search')) throw new UnauthorizedException('Permission customer.search required');
    return this.service.searchCustomers(q, Number(page), Number(pageSize), product);
  }
  @Post('customers/references') @UseGuards(AuthGuard) @ApiBearerAuth()
  linkCustomer(@Req() req: Request & { user?: CurrentUser }, @Body() body: { bankingCustomerId: string }) {
    if (!this.service.can(userOf(req), 'customer.view')) throw new UnauthorizedException('Permission customer.view required');
    return this.service.linkCustomer(userOf(req), body.bankingCustomerId);
  }
  @Get('customers/:id/360') @UseGuards(AuthGuard) @ApiBearerAuth()
  customer360(@Req() req: Request & { user?: CurrentUser }, @Param('id') id: string) {
    if (!this.service.can(userOf(req), 'customer.view')) throw new UnauthorizedException('Permission customer.view required');
    return this.service.getCustomer360(id);
  }

  @Get('tickets') @UseGuards(AuthGuard) @ApiBearerAuth()
  tickets(@Req() req: Request & { user?: CurrentUser }, @Query('type') type?: string, @Query('status') status?: string, @Query('search') search?: string, @Query('page') page = '1', @Query('pageSize') pageSize = '20') {
    if (!this.service.can(userOf(req), 'ticket.view')) throw new UnauthorizedException('Permission ticket.view required');
    return this.service.listTickets({ type, status, search, page: Number(page), pageSize: Number(pageSize) });
  }
  @Post('tickets') @UseGuards(AuthGuard) @ApiBearerAuth()
  createTicket(@Req() req: Request & { user?: CurrentUser }, @Body() body: any) {
    if (!this.service.can(userOf(req), 'ticket.create')) throw new UnauthorizedException('Permission ticket.create required');
    return this.service.createTicket(userOf(req), body);
  }
  @Patch('tickets/:id/status') @UseGuards(AuthGuard) @ApiBearerAuth()
  updateStatus(@Req() req: Request & { user?: CurrentUser }, @Param('id') id: string, @Body() body: { status: string; comment?: string }) {
    if (!this.service.can(userOf(req), 'ticket.update')) throw new UnauthorizedException('Permission ticket.update required');
    return this.service.transitionTicket(userOf(req), id, body.status, body.comment);
  }
  @Post('tickets/:id/assign') @UseGuards(AuthGuard) @ApiBearerAuth()
  assign(@Req() req: Request & { user?: CurrentUser }, @Param('id') id: string, @Body() body: { userId?: string; team?: string }) {
    if (!this.service.can(userOf(req), 'ticket.assign')) throw new UnauthorizedException('Permission ticket.assign required');
    return this.service.assignTicket(userOf(req), id, body.userId, body.team);
  }
  @Post('tickets/:id/queue-approval') @UseGuards(AuthGuard) @ApiBearerAuth()
  queueApproval(@Req() req: Request & { user?: CurrentUser }, @Param('id') id: string, @Body() body: { assignedRole?: string }) {
    if (!this.service.can(userOf(req), 'ticket.update')) throw new UnauthorizedException('Permission ticket.update required');
    return this.service.queueApproval(userOf(req), id, body.assignedRole);
  }
  @Get('tickets/:id') @UseGuards(AuthGuard) @ApiBearerAuth()
  ticketDetail(@Req() req: Request & { user?: CurrentUser }, @Param('id') id: string) {
    if (!this.service.can(userOf(req), 'ticket.view')) throw new UnauthorizedException('Permission ticket.view required');
    return this.service.ticketDetail(id);
  }

  @Get('catalog') @UseGuards(AuthGuard) @ApiBearerAuth() catalog() { return this.service.catalog(); }
  @Get('workflows') @UseGuards(AuthGuard) @ApiBearerAuth() workflowsList(@Req() req: Request & { user?: CurrentUser }) {
    if (!this.service.can(userOf(req), 'workflow.view')) throw new UnauthorizedException('Permission workflow.view required');
    return this.workflows.list();
  }
  @Post('workflows') @UseGuards(AuthGuard) @ApiBearerAuth()
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
  createWorkflow(@Req() req: Request & { user?: CurrentUser }, @Body() body: any) {
    if (!this.service.can(userOf(req), 'workflow.edit')) throw new UnauthorizedException('Workflow editor permission required');
    return this.workflows.create(userOf(req).id, body);
  }
  @Patch('workflows/:id/draft') @UseGuards(AuthGuard) @ApiBearerAuth()
  updateWorkflowDraft(@Req() req: Request & { user?: CurrentUser }, @Param('id') id: string, @Body() body: { graph: any; expectedVersionId?: string }) {
    if (!this.service.can(userOf(req), 'workflow.edit')) throw new UnauthorizedException('Workflow editor permission required');
    return this.workflows.saveDraft(userOf(req).id, id, body.graph, body.expectedVersionId);
  }
  @Post('workflows/:id/publish') @UseGuards(AuthGuard) @ApiBearerAuth()
  publishWorkflow(@Req() req: Request & { user?: CurrentUser }, @Param('id') id: string, @Body() body: { expectedVersionId?: string }) {
    if (!this.service.can(userOf(req), 'workflow.publish')) throw new UnauthorizedException('Workflow publisher permission required');
    return this.workflows.publish(userOf(req).id, id, body.expectedVersionId);
  }
  @Post('workflows/:id/clone') @UseGuards(AuthGuard) @ApiBearerAuth()
  cloneWorkflow(@Req() req: Request & { user?: CurrentUser }, @Param('id') id: string, @Body() body: { name?: string }) {
    if (!this.service.can(userOf(req), 'workflow.edit')) throw new UnauthorizedException('Workflow editor permission required');
    return this.workflows.cloneVersion(userOf(req).id, id, body.name);
  }
  @Post('workflows/:id/execute') @UseGuards(AuthGuard) @ApiBearerAuth()
  startWorkflow(@Req() req: Request & { user?: CurrentUser }, @Param('id') id: string, @Body() body: { variables?: Record<string, unknown>; ticketId?: string }) {
    if (!this.service.can(userOf(req), 'workflow.execute')) throw new UnauthorizedException('Workflow execution permission required');
    return this.workflows.start(userOf(req).id, id, body.variables || {}, body.ticketId);
  }
  @Get('workflow-instances') @UseGuards(AuthGuard) @ApiBearerAuth() workflowInstances(@Req() req: Request & { user?: CurrentUser }) {
    if (!this.service.can(userOf(req), 'workflow.view')) throw new UnauthorizedException('Workflow monitoring permission required');
    return this.workflows.instances();
  }
  @Get('tasks') @UseGuards(AuthGuard) @ApiBearerAuth() workflowTasks(@Req() req: Request & { user?: CurrentUser }) {
    if (!this.service.can(userOf(req), 'task.view')) throw new UnauthorizedException('Permission task.view required');
    return this.workflows.tasks(userOf(req));
  }
  @Post('tasks/:id/complete') @UseGuards(AuthGuard) @ApiBearerAuth()
  completeTask(@Req() req: Request & { user?: CurrentUser }, @Param('id') id: string, @Body() body: { result?: unknown }) {
    if (!this.service.can(userOf(req), 'task.complete')) throw new UnauthorizedException('Task completion permission required');
    return this.workflows.completeTask(userOf(req), id, body.result);
  }
  @Get('approvals') @UseGuards(AuthGuard) @ApiBearerAuth() approvals(@Req() req: Request & { user?: CurrentUser }) {
    if (!this.service.can(userOf(req), 'approval.view')) throw new UnauthorizedException('Permission approval.view required');
    return this.service.approvals(userOf(req));
  }
  @Post('approvals/:id/decision') @UseGuards(AuthGuard) @ApiBearerAuth()
  decideApproval(@Req() req: Request & { user?: CurrentUser }, @Param('id') id: string, @Body() body: { decision: string; comment?: string }) {
    if (!this.service.can(userOf(req), `approval.${String(body.decision || '').toLowerCase()}`)) throw new UnauthorizedException('Approval decision permission required');
    return this.service.decideApproval(userOf(req), id, body.decision, body.comment || '');
  }

  @Get('reports/summary') @UseGuards(AuthGuard) @ApiBearerAuth() reports(@Req() req: Request & { user?: CurrentUser }) {
    if (!this.service.can(userOf(req), 'ticket.view')) throw new UnauthorizedException('Permission report.view required');
    return this.service.reports();
  }
  @Get('admin/banking-integration') @UseGuards(AuthGuard) @ApiBearerAuth()
  integrationStatus(@Req() req: Request & { user?: CurrentUser }) {
    if (!userOf(req).roles.includes('ADMIN')) throw new UnauthorizedException('Administrator role required');
    return { provider: this.banking.providerName, baseUrl: process.env.BANKING_BASE_URL ? new URL(process.env.BANKING_BASE_URL).origin : null, authType: process.env.BANKING_AUTH_TYPE || 'X_API_KEY', writeEnabled: false, allowedHosts: (process.env.BANKING_ALLOWED_HOSTS || '').split(',').filter(Boolean) };
  }

  // Genesys API-first integration endpoint. Requires a dedicated integration key, never browser trust.
  @Post('integrations/genesys/interactions') createGenesysInteraction(@Headers('x-api-key') key: string, @Body() body: any) {
    const configured = process.env.API_KEY_GENESYS_CRM;
    const suppliedHash = createHash('sha256').update(String(key || '')).digest();
    const expectedHash = createHash('sha256').update(String(configured || randomBytes(32).toString('hex'))).digest();
    if (!configured || !timingSafeEqual(suppliedHash, expectedHash)) throw new UnauthorizedException('Valid Genesys CRM integration key is required');
    return this.service.createInteractionFromGenesys(body);
  }
}
