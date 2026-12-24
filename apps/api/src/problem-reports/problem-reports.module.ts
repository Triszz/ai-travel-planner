import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { PlacesModule } from '../places/places.module.js';
import { PrismaClientProvider } from '../places/repositories/prisma-client.js';
import { PlacesService } from '../places/places.service.js';
import { ObservabilityModule } from '../observability/observability.module.js';
import { TELEMETRY_STORE } from '../observability/observability.service.js';
import type { TelemetryStore } from '../observability/telemetry-store.js';
import { PLANNING_RUN_REPOSITORY } from '../planning-runs/planning-run.repository.js';
import type { PlanningRunRepository } from '../planning-runs/planning-run.repository.js';
import { PlanningRunsModule } from '../planning-runs/planning-runs.module.js';
import { PrismaProblemReportRepository } from './prisma-problem-report.repository.js';
import { PROBLEM_REPORT_REPOSITORY } from './problem-report.repository.js';
import type { ProblemReportRepository } from './problem-report.repository.js';
import { ProblemReportsController } from './problem-reports.controller.js';
import { ProblemReportsService } from './problem-reports.service.js';

/**
 * The "report a problem" module: a member's reports about places.
 *
 * It imports `PlacesModule` to check that a reported place exists, so the
 * place data keeps one reader instead of a second copy here. It imports
 * `PlanningRunsModule` for who a run belongs to, and `ObservabilityModule` for
 * the telemetry stream the run's events live in: the reporter-safe log is built
 * from the same stream the operator view reads, not from a second one.
 */
@Module({
  imports: [
    DatabaseModule,
    AuthModule,
    PlacesModule,
    PlanningRunsModule,
    ObservabilityModule,
  ],
  controllers: [ProblemReportsController],
  providers: [
    {
      provide: PROBLEM_REPORT_REPOSITORY,
      useFactory: (provider: PrismaClientProvider): ProblemReportRepository =>
        new PrismaProblemReportRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },
    {
      provide: ProblemReportsService,
      useFactory: (
        reports: ProblemReportRepository,
        places: PlacesService,
        runs: PlanningRunRepository,
        telemetry: TelemetryStore,
      ) => new ProblemReportsService({ reports, places, runs, telemetry }),
      inject: [
        PROBLEM_REPORT_REPOSITORY,
        PlacesService,
        PLANNING_RUN_REPOSITORY,
        TELEMETRY_STORE,
      ],
    },
  ],
})
export class ProblemReportsModule {}
