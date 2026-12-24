import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { PrismaClientProvider } from '../places/repositories/prisma-client.js';
import {
  createOperatorDirectory,
  OBSERVABILITY_OPERATOR_IDS_ENV,
  OPERATOR_DIRECTORY,
  OperatorGuard,
} from './operator-access.js';
import { ObservabilityController } from './observability.controller.js';
import {
  ALERT_HISTORY_STORE,
  EVALUATION_LEASE,
  EVALUATION_LOG,
  OBSERVABILITY_CLOCK,
  ObservabilityService,
  TELEMETRY_STORE,
} from './observability.service.js';
import {
  createFileAlertHistoryStore,
  type AlertHistoryStore,
} from './alerting.js';
import {
  createFileTelemetryStore,
  type TelemetryStore,
} from './telemetry-store.js';
import {
  createMemoryEvaluationLog,
  createSerializedLease,
} from './file-evaluator.js';
import {
  createPrismaAlertHistoryStore,
  createPrismaEvaluationLog,
  createPrismaLease,
  createPrismaTelemetryStore,
} from './prisma-stores.js';
import type { EvaluationLease, EvaluationLog } from './evaluator.js';
import {
  alertHistoryPathFromEnv,
  isProduction,
  leasePathFromEnv,
  schedulerStatusFromEnv,
  storageBackendFromEnv,
  telemetryPathFromEnv,
} from './config.js';

// Re-exported so the CLI and the agent module import one module, not two.
export {
  alertHistoryPathFromEnv,
  leasePathFromEnv,
  schedulerStatusFromEnv,
  storageBackendFromEnv,
  telemetryPathFromEnv,
} from './config.js';

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [ObservabilityController],
  providers: [
    OperatorGuard,
    {
      provide: OPERATOR_DIRECTORY,
      useFactory: () =>
        createOperatorDirectory(process.env[OBSERVABILITY_OPERATOR_IDS_ENV]),
    },
    {
      provide: TELEMETRY_STORE,
      useFactory: (prisma: PrismaClientProvider): TelemetryStore =>
        storageBackendFromEnv(process.env) === 'postgresql'
          ? createPrismaTelemetryStore(prisma.getClientSource())
          : createFileTelemetryStore(telemetryPathFromEnv(process.env)),
      inject: [PrismaClientProvider],
    },
    {
      provide: ALERT_HISTORY_STORE,
      useFactory: (prisma: PrismaClientProvider): AlertHistoryStore =>
        storageBackendFromEnv(process.env) === 'postgresql'
          ? createPrismaAlertHistoryStore(prisma.getClientSource())
          : createFileAlertHistoryStore(alertHistoryPathFromEnv(process.env)),
      inject: [PrismaClientProvider],
    },
    {
      provide: EVALUATION_LEASE,
      useFactory: (prisma: PrismaClientProvider): EvaluationLease =>
        storageBackendFromEnv(process.env) === 'postgresql'
          ? createPrismaLease(prisma.getClientSource())
          : createSerializedLease(leasePathFromEnv(process.env)),
      inject: [PrismaClientProvider],
    },
    {
      provide: EVALUATION_LOG,
      useFactory: (prisma: PrismaClientProvider): EvaluationLog =>
        storageBackendFromEnv(process.env) === 'postgresql'
          ? createPrismaEvaluationLog(prisma.getClientSource())
          : createMemoryEvaluationLog(),
      inject: [PrismaClientProvider],
    },
    {
      provide: OBSERVABILITY_CLOCK,
      useFactory: () => () => Date.now(),
    },
    {
      provide: ObservabilityService,
      useFactory: (
        store: TelemetryStore,
        history: AlertHistoryStore,
        now: () => number,
        lease: EvaluationLease,
        log: EvaluationLog,
      ) =>
        new ObservabilityService(
          store,
          history,
          now,
          lease,
          log,
          storageBackendFromEnv(process.env),
          schedulerStatusFromEnv(process.env),
          isProduction(process.env),
        ),
      inject: [
        TELEMETRY_STORE,
        ALERT_HISTORY_STORE,
        OBSERVABILITY_CLOCK,
        EVALUATION_LEASE,
        EVALUATION_LOG,
      ],
    },
  ],
  exports: [ObservabilityService, TELEMETRY_STORE, ALERT_HISTORY_STORE],
})
export class ObservabilityModule {}
