import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class DatabaseService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  async onModuleInit() {
    await this.$connect();
    if (process.env.DATABASE_URL?.startsWith('file:')) {
      await this.$queryRawUnsafe('PRAGMA journal_mode=WAL');
      await this.$queryRawUnsafe('PRAGMA busy_timeout=5000');
      await this.$queryRawUnsafe('PRAGMA foreign_keys=ON');
    }
  }
  async onModuleDestroy() { await this.$disconnect(); }
}
