import { Module } from '@nestjs/common';

import { DatabaseModule } from '../database/database.module.js';
import { PrismaClientProvider } from '../places/repositories/prisma-client.js';
import { PLANNING_RUN_REPOSITORY } from './planning-run.repository.js';
import type { PlanningRunRepository } from './planning-run.repository.js';
import { PrismaPlanningRunRepository } from './prisma-planning-run.repository.js';

/**
 * Run ownership, shared by the agent that records a run and the reports that
 * read one back.
 *
 * One module rather than a provider in each: the writer and the reader must
 * agree on what a run row means, and a second copy of the token would let them
 * drift apart.
 */
@Module({
  imports: [DatabaseModule],
  providers: [
    {
      provide: PLANNING_RUN_REPOSITORY,
      useFactory: (provider: PrismaClientProvider): PlanningRunRepository =>
        new PrismaPlanningRunRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },
  ],
  exports: [PLANNING_RUN_REPOSITORY],
})
export class PlanningRunsModule {}
