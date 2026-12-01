import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';

const db = new PrismaClient();
const permissions = ['customer.search','customer.view','customer.view_sensitive','ticket.view','ticket.create','ticket.update','ticket.assign','approval.view','approval.approve','approval.reject','workflow.view','workflow.edit','workflow.publish','workflow.execute','task.view','task.complete','audit.view','report.view','integration.manage'];
const services = [
  ['CC_FEE_WAIVER','Credit Card Fee Waiver','ขอยกเว้นค่าธรรมเนียม','CREDIT_CARD'],
  ['CC_REPLACEMENT','Credit Card Replacement','ขอเปลี่ยนบัตรเครดิต','CREDIT_CARD'],
  ['CC_BLOCK','Credit Card Blocking','ขออายัดบัตรเครดิต','CREDIT_CARD'],
  ['CC_UNBLOCK','Credit Card Unblocking','ขอปลดอายัดบัตรเครดิต','CREDIT_CARD'],
  ['LOAN_RATE_REVIEW','Loan Interest Rate Review','ขอทบทวนอัตราดอกเบี้ยสินเชื่อ','LOAN'],
  ['PROFILE_UPDATE','Customer Contact Information Update','แก้ไขข้อมูลติดต่อ','PROFILE'],
  ['MOBILE_ASSIST','Mobile Banking Assistance','ขอความช่วยเหลือ Mobile Banking','DIGITAL'],
  ['INTERNET_ASSIST','Internet Banking Assistance','ขอความช่วยเหลือ Internet Banking','DIGITAL'],
  ['CREDIT_LIMIT_REVIEW','Credit Limit Review','ขอทบทวนวงเงินบัตร','CREDIT_CARD'],
  ['STATEMENT_REQUEST','Bank Statement Request','ขอรายการเดินบัญชี','ACCOUNT'],
  ['CALLBACK','Customer Callback Request','ขอให้ติดต่อกลับ','GENERAL'],
  ['TRANSACTION_DISPUTE','Transaction Dispute','โต้แย้งรายการธุรกรรม','DISPUTE'],
] as const;

async function main() {
  const role = await db.role.upsert({ where: { code: 'ADMIN' }, update: {}, create: { code: 'ADMIN', name: 'System Administrator' } });
  const permissionRows = await Promise.all(permissions.map(code => db.permission.upsert({ where: { code }, update: {}, create: { code } })));
  for (const permission of permissionRows) await db.rolePermission.upsert({ where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } }, update: {}, create: { roleId: role.id, permissionId: permission.id } });
  const configured = process.env.CRM_ADMIN_PASSWORD;
  if (configured && configured.length >= 14 && !configured.startsWith('Change-this')) {
    const user = await db.user.upsert({ where: { username: 'admin' }, update: { displayName: 'CRM Administrator', passwordHash: await bcrypt.hash(configured, 12) }, create: { username: 'admin', displayName: 'CRM Administrator', passwordHash: await bcrypt.hash(configured, 12) } });
    await db.userRole.upsert({ where: { userId_roleId: { userId: user.id, roleId: role.id } }, update: {}, create: { userId: user.id, roleId: role.id } });
  }
  const supervisorPassword = process.env.CRM_SUPERVISOR_PASSWORD;
  if (supervisorPassword && supervisorPassword.length >= 14 && !supervisorPassword.startsWith('Change-this')) {
    const supervisorRole = await db.role.upsert({ where: { code: 'SUPERVISOR' }, update: {}, create: { code: 'SUPERVISOR', name: 'Service Supervisor' } });
    const supervisor = await db.user.upsert({ where: { username: 'supervisor' }, update: { displayName: 'CRM Supervisor', passwordHash: await bcrypt.hash(supervisorPassword, 12) }, create: { username: 'supervisor', displayName: 'CRM Supervisor', passwordHash: await bcrypt.hash(supervisorPassword, 12) } });
    await db.userRole.upsert({ where: { userId_roleId: { userId: supervisor.id, roleId: supervisorRole.id } }, update: {}, create: { userId: supervisor.id, roleId: supervisorRole.id } });
  }
  const integrationActor = await db.user.findUnique({ where: { username: 'genesys-integration' } });
  if (!integrationActor) await db.user.create({ data: { username: 'genesys-integration', displayName: 'Genesys API Integration', passwordHash: await bcrypt.hash(randomBytes(48).toString('base64url'), 12) } });
  for (const [code, nameEn, nameTh, category] of services) {
    await db.serviceCatalogItem.upsert({ where: { code }, update: { nameEn, nameTh, category }, create: { code, nameEn, nameTh, category, fulfillmentMode: 'MANUAL_TASK', active: true } });
  }
  const connection = await db.bankingConnection.findFirst();
  if (!connection) await db.bankingConnection.create({ data: { name: 'Bank of MFEC', providerType: 'BANK_OF_MFEC', authType: 'X_API_KEY', writeEnabled: false } });
  console.log('CRM seed complete. Banking writes remain disabled.');
}
main().finally(() => db.$disconnect());
