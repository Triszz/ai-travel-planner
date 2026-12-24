import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';

import {
  AuthenticationGuard,
  type AuthenticatedRequest,
} from '../auth/authentication.guard.js';
import { callerId } from '../groups/caller-id.js';
import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import {
  parseProblemReportBody,
  parseProblemReportQuery,
  ProblemReportRequestError,
} from './problem-report.request.js';
import { ProblemReportsService } from './problem-reports.service.js';
import type { ReporterRunLogView } from './reporter-run-log.js';

/**
 * `POST /problem-reports`, `GET /problem-reports`.
 *
 * The member is whoever the verified token says: there is no user id in the
 * path, the body or the query, so another member's reports are unreachable
 * here by design rather than by a check that could be forgotten.
 *
 * The list is the member's own reports, newest first, optionally filtered by
 * category or run so a report can be found from the run it came from.
 */
@Controller('problem-reports')
@UseGuards(AuthenticationGuard)
export class ProblemReportsController {
  constructor(
    @Inject(ProblemReportsService)
    private readonly reports: ProblemReportsService,
  ) {}

  @Post()
  async submit(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
    @Body() body: unknown,
  ) {
    let input;

    try {
      input = parseProblemReportBody(body);
    } catch (error) {
      if (error instanceof ProblemReportRequestError) {
        throw new ProblemDetailsException(error.problem);
      }

      throw error;
    }

    const result = await this.reports.submit(callerId(request), input);

    // 201 for a new report, 200 for one that already existed: the client can
    // tell "stored now" from "you already reported this" without guessing.
    response.status(result.created ? 201 : 200);

    return result.report;
  }

  @Get()
  async list(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    let filter;

    try {
      filter = parseProblemReportQuery(query);
    } catch (error) {
      if (error instanceof ProblemReportRequestError) {
        throw new ProblemDetailsException(error.problem);
      }

      throw error;
    }

    return this.reports.list(callerId(request), filter);
  }

  /**
   * `GET /problem-reports/:reportId/run-log`: the safe log of the run this
   * report points at.
   *
   * The member comes from the token, never from the path: there is no user id
   * to change. It is a separate route from the operator observability one on
   * purpose - a reporter gets a narrow, redacted view of their own run, not the
   * raw telemetry stream.
   */
  @Get(':reportId/run-log')
  async runLog(
    @Req() request: AuthenticatedRequest,
    @Param('reportId') reportId: string,
  ): Promise<ReporterRunLogView> {
    return this.reports.runLog(callerId(request), reportId);
  }
}
