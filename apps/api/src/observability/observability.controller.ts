/**
 * The observability HTTP surface. Read-only, deliberately.
 *
 * There is no POST, PATCH or DELETE here: an operator can read the stream, one
 * run and the alert history, and nothing else. Starting a run stays on
 * `POST /planning-runs`, where the caller's own membership is checked.
 */

import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';

import { AuthenticationGuard } from '../auth/authentication.guard.js';
import { OperatorGuard } from './operator-access.js';
import {
  ObservabilityService,
  type AlertHistoryView,
  type HealthView,
  type MetricsView,
  type RunLookupView,
} from './observability.service.js';

@Controller('observability')
@UseGuards(AuthenticationGuard, OperatorGuard)
export class ObservabilityController {
  constructor(private readonly service: ObservabilityService) {}

  /** `GET /observability/health` */
  @Get('health')
  health(): Promise<HealthView> {
    return this.service.health();
  }

  /** `GET /observability/metrics[?from=...&to=...]` */
  @Get('metrics')
  metrics(
    @Query('from') from?: string,
    @Query('to') to?: string,
  ): Promise<MetricsView> {
    return this.service.metrics({
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
    });
  }

  /** `GET /observability/runs/:runId` */
  @Get('runs/:runId')
  run(@Param('runId') runId: string): Promise<RunLookupView> {
    return this.service.run(runId);
  }

  /** `GET /observability/alerts` */
  @Get('alerts')
  alerts(): Promise<AlertHistoryView> {
    return this.service.alertHistory();
  }
}
