import { Module } from '@nestjs/common';

import { DatabaseModule } from '../database/database.module.js';
import { PrismaClientProvider } from '../places/repositories/prisma-client.js';
import { storageBackendFromEnv } from './config.js';
import { createPrismaTelemetryAppender } from './prisma-stores.js';
import { createTelemetryRecorder } from './recorder.js';
import {
  createDurableTelemetrySink,
  createFileTelemetrySink,
  type TelemetrySink,
} from './sink.js';
import { join } from 'node:path';

/**
 * The one telemetry stream of the application.
 *
 * It is a module of its own because more than one feature now writes to it:
 * the agent loop writes its spans, and the plan lifecycle writes
 * `request.opened` and `plan.saved`. Two recorders over two sinks would still
 * be two streams, and a reader that sees only one of them could not pair the
 * events of a single request. One provider, injected everywhere, keeps the
 * stream single.
 *
 * Where it goes is decided once, by the same rule the dashboard's reader uses:
 * PostgreSQL when the deployment has one (its filesystem is ephemeral), a
 * JSONL file otherwise (a local checkout).
 */
export const TELEMETRY_SINK = Symbol('TELEMETRY_SINK');

@Module({
  imports: [DatabaseModule],
  providers: [
    {
      provide: TELEMETRY_SINK,
      useFactory: (prismaClient: PrismaClientProvider): TelemetrySink =>
        storageBackendFromEnv(process.env) === 'postgresql'
          ? createDurableTelemetrySink(
              createPrismaTelemetryAppender(() => prismaClient.getClient()),
            )
          : createFileTelemetrySink(
              process.env.AGENT_TELEMETRY_PATH ??
                join(process.cwd(), 'logs', 'agent-telemetry.jsonl'),
              { stdout: process.env.AGENT_RUN_LOG_STDOUT === '1' },
            ),
      inject: [PrismaClientProvider],
    },
  ],
  exports: [TELEMETRY_SINK],
})
export class TelemetryModule {}

/** The recorder over the application's one sink. */
export function telemetryRecorderFor(sink: TelemetrySink) {
  return createTelemetryRecorder({ sink });
}
