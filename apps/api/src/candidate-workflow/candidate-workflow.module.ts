import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { PrismaClientProvider } from '../places/repositories/prisma-client.js';
import { BUDGET_PERSISTENCE_REPOSITORY } from './repositories/repository.tokens.js';
import { CANDIDATE_ITEM_REPOSITORY } from './repositories/repository.tokens.js';
import { CANDIDATE_SHORTLIST_REPOSITORY } from './repositories/repository.tokens.js';
import { IDEMPOTENCY_REPOSITORY } from './repositories/repository.tokens.js';
import type {
  CandidateItemRepository,
  CandidateShortlistRepository,
} from './repositories/repository.interfaces.js';
import type { BudgetPersistenceRepository } from './repositories/budget-ledger.port.js';
import type { IdempotencyRepository } from './repositories/idempotency.port.js';
import { PrismaBudgetPersistenceRepository } from './repositories/prisma/prisma-budget.persistence.js';
import { PrismaIdempotencyRepository } from './repositories/prisma/prisma-idempotency.repository.js';
import {
  PrismaCandidateItemRepository,
  PrismaCandidateShortlistRepository,
} from './repositories/prisma/prisma-shortlist.repositories.js';

/// DI providers for the C2-A persistence primitives only. No controllers,
/// services or runtime policy are wired here yet.
@Module({
  imports: [DatabaseModule],
  providers: [
    {
      provide: CANDIDATE_SHORTLIST_REPOSITORY,
      useFactory: (
        provider: PrismaClientProvider,
      ): CandidateShortlistRepository =>
        new PrismaCandidateShortlistRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },
    {
      provide: CANDIDATE_ITEM_REPOSITORY,
      useFactory: (provider: PrismaClientProvider): CandidateItemRepository =>
        new PrismaCandidateItemRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },
    {
      provide: BUDGET_PERSISTENCE_REPOSITORY,
      useFactory: (
        provider: PrismaClientProvider,
      ): BudgetPersistenceRepository =>
        new PrismaBudgetPersistenceRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },
    {
      provide: IDEMPOTENCY_REPOSITORY,
      useFactory: (provider: PrismaClientProvider): IdempotencyRepository =>
        new PrismaIdempotencyRepository(provider.getClientSource()),
      inject: [PrismaClientProvider],
    },
  ],
  exports: [
    CANDIDATE_SHORTLIST_REPOSITORY,
    CANDIDATE_ITEM_REPOSITORY,
    BUDGET_PERSISTENCE_REPOSITORY,
    IDEMPOTENCY_REPOSITORY,
  ],
})
export class CandidateWorkflowModule {}
