import { Module } from '@nestjs/common';
import { AppController, AuthGuard } from './app.controller';
import { AppService } from './app.service';
import { BankOfMFECProvider, BankingProviderFactory, MockBankingProvider } from './banking.provider';
import { DatabaseService } from './database.service';
import { WorkflowService } from './workflow.service';
import { WorkflowRuntime } from './workflow.runtime';

@Module({ controllers: [AppController], providers: [DatabaseService, AppService, AuthGuard, BankOfMFECProvider, MockBankingProvider, BankingProviderFactory, WorkflowService, WorkflowRuntime] })
export class AppModule {}
