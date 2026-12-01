import 'reflect-metadata';
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { randomUUID } from 'node:crypto';
import { Logger, ValidationPipe } from '@nestjs/common';
import type { Request, Response, NextFunction } from 'express';

async function bootstrap() {
  const logger = new Logger('HTTP');
  const sessionSecret = process.env.SESSION_SECRET || '';
  const placeholderSecret = /^(replace|change|your|example|test)[-_ ]/i.test(sessionSecret) || /^(.)\1+$/.test(sessionSecret);
  if (process.env.NODE_ENV === 'production' && (Buffer.byteLength(sessionSecret) < 32 || placeholderSecret)) {
    throw new Error('Production requires a unique SESSION_SECRET of at least 32 bytes');
  }
  const app = await NestFactory.create(AppModule, { bodyParser: false, logger: ['error','warn','log'] });
  const trustProxy = process.env.TRUST_PROXY_HOPS;
  if (trustProxy !== undefined) {
    const hops = Number(trustProxy);
    if (!Number.isInteger(hops) || hops < 1 || hops > 10) throw new Error('TRUST_PROXY_HOPS must be an integer from 1 to 10 when configured');
    app.getHttpAdapter().getInstance().set('trust proxy', hops);
  }
  app.use(require('express').json({ limit: process.env.JSON_BODY_LIMIT || '256kb' }));
  app.use(require('express').urlencoded({ extended: false, limit: process.env.JSON_BODY_LIMIT || '256kb' }));
  app.use((request: Request & { correlationId?: string }, response: Response, next: NextFunction) => {
    const candidate = request.headers['x-correlation-id'];
    request.correlationId = typeof candidate === 'string' && /^[A-Za-z0-9._-]{1,100}$/.test(candidate) ? candidate : randomUUID();
    response.setHeader('X-Correlation-ID', request.correlationId);
    const started = Date.now();
    response.on('finish', () => {
      const route = request.route?.path;
      const safePath = typeof route === 'string' ? `${request.baseUrl}${route}` : '/unmatched';
      logger.log(`${request.method} ${safePath} ${response.statusCode} ${Date.now() - started}ms correlation=${request.correlationId}`);
    });
    next();
  });
  app.use(helmet());
  const origins = (process.env.WEB_ORIGIN || 'http://localhost:5173').split(',').map(origin => origin.trim()).filter(Boolean);
  for (const origin of origins) {
    let parsed: URL;
    try { parsed = new URL(origin); } catch { throw new Error('WEB_ORIGIN must contain comma-separated absolute origins'); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin || origin === '*') throw new Error(`Invalid WEB_ORIGIN entry: ${origin}`);
    if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:') throw new Error('Production WEB_ORIGIN values must use HTTPS');
  }
  app.enableCors({ origin: origins, credentials: true, methods: ['GET','POST','PATCH','OPTIONS'], allowedHeaders: ['Content-Type','X-CSRF-Token','X-API-Key','X-Correlation-ID'] });
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
  app.enableShutdownHooks();
  if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_API_DOCS === 'true') {
    const config = new DocumentBuilder().setTitle('MFEC Banking CRM API').setDescription('Independent customer service orchestration API. Banking system remains authoritative for customer and product data.').setVersion('0.1.0').addBearerAuth().build();
    SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, config));
  }
  await app.listen(Number(process.env.PORT || 4200), process.env.HOST || '127.0.0.1');
}
void bootstrap().catch(error => { console.error('CRM API startup failed', error); process.exitCode = 1; });
