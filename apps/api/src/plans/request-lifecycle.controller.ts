import { randomUUID } from 'node:crypto';

import { Body, Controller, Inject, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';

import { AuthenticationGuard } from '../auth/authentication.guard.js';
import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import { isTelemetryMode, type TelemetryMode } from '../observability/event.js';
import type { TelemetryRecorder } from '../observability/recorder.js';
import {
  TELEMETRY_SINK,
  telemetryRecorderFor,
} from '../observability/telemetry.module.js';
import type { TelemetrySink } from '../observability/sink.js';
import { PLANNING_REQUEST_REPOSITORY } from './repositories/repository.tokens.js';
import type { PlanningRequestRepository } from './repositories/planning-request.repository.js';

/**
 * The request lifecycle: where one measured planning request begins.
 *
 * A request starts when the user opens the planning page of a mode, so that
 * boundary is recorded by the server that renders it, not by the browser's
 * clock. The id is minted here, returned to the page, and carried by the page's
 * form through draft creation and every edit to Save, which emits the matching
 * `plan.saved`.
 *
 * It is authenticated because a request belongs to a user: an anonymous open
 * would be an event nobody can attribute, and the same endpoint would be a way
 * to fill the stream.
 */
interface RequestOpenedBody {
  readonly mode?: unknown;
}

@Controller('request-lifecycle')
@UseGuards(AuthenticationGuard)
export class RequestLifecycleController {
  private readonly telemetry: TelemetryRecorder;

  constructor(
    @Inject(TELEMETRY_SINK) sink: TelemetrySink,
    @Inject(PLANNING_REQUEST_REPOSITORY)
    private readonly requests: PlanningRequestRepository,
  ) {
    this.telemetry = telemetryRecorderFor(sink);
  }

  /**
   * `POST /api/v1/request-lifecycle/opened`: starts one measured request.
   *
   * The response is the id to carry; the event is the evidence. The mode must
   * be stated by the page that knows it, and an unknown value is refused
   * rather than defaulted, because a mislabelled request would corrupt the
   * Agent-vs-Manual comparison.
   */
  @Post('opened')
  async open(
    @Req() request: Request,
    @Body() body: RequestOpenedBody,
  ): Promise<{
    readonly requestId: string;
    readonly mode: TelemetryMode;
  }> {
    const mode = body?.mode;

    if (!isTelemetryMode(mode)) {
      throw new ProblemDetailsException({
        status: 400,
        type: 'invalid-mode',
        code: 'INVALID_MODE',
        title: 'Bad Request',
        detail: 'mode must be "agent" or "manual".',
        extensions: { field: 'mode' },
      });
    }

    const ownerId = (request as Request & { user: { userId: string } }).user
      .userId;

    const requestId = randomUUID();

    // The registry is written before the event: a request that a draft could
    // not be attributed to must not appear in the stream as opened.
    await this.requests.create({
      requestId,
      mode,
      ownerId,
      createdAt: new Date(),
    });

    this.telemetry.emit('request.opened', { requestId, mode });

    return { requestId, mode };
  }
}
