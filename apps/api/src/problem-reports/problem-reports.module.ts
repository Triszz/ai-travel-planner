import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { PlacesModule } from '../places/places.module.js';
import { PrismaClientProvider } from '../places/repositories/prisma-client.js';
import { PlacesService } from '../places/places.service.js';
import { PrismaProblemReportRepository } from './prisma-problem-report.repository.js';
import { PROBLEM_REPORT_REPOSITORY } from './problem-report.repository.js';
import type { ProblemReportRepository } from './problem-report.repository.js';
import { ProblemReportsController } from './problem-reports.controller.js';
import { ProblemReportsService } from './problem-reports.service.js';

/**
 * The "report a problem" module: a member's reports about places.
 *
 * It imports `PlacesModule` to check that a reported place exists, so the
 * place data keeps one reader instead of a second copy here.
 */
@Module({
  imports: [DatabaseModule, AuthModule, PlacesModule],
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
      useFactory: (reports: ProblemReportRepository, places: PlacesService) =>
        new ProblemReportsService({ reports, places }),
      inject: [PROBLEM_REPORT_REPOSITORY, PlacesService],
    },
  ],
})
export class ProblemReportsModule {}
