import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import type { PlacesService } from '../places/places.service.js';
import type { PlanningRunRepository } from '../planning-runs/planning-run.repository.js';
import type { TelemetryStore } from '../observability/telemetry-store.js';
import {
  buildReporterRunLog,
  type ReporterRunLogView,
} from './reporter-run-log.js';
import type {
  ProblemReportEntry,
  ProblemReportList,
} from './domain/problem-report.js';
import type {
  ProblemReportFilter,
  ProblemReportRepository,
} from './problem-report.repository.js';

function placeNotFound(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 404,
    type: 'place-not-found',
    code: 'PLACE_NOT_FOUND',
    title: 'Not Found',
    detail: 'The requested place was not found.',
  });
}

/**
 * The answer for a report the caller does not own, and for one that does not
 * exist.
 *
 * One answer for both: a member must not learn whether another member's report
 * exists. `report-not-found` names no owner and no id.
 */
function reportNotFound(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 404,
    type: 'report-not-found',
    code: 'REPORT_NOT_FOUND',
    title: 'Not Found',
    detail: 'The requested report was not found.',
  });
}

/**
 * The answer for a report naming a run the caller does not own — including
 * one that was never recorded.
 *
 * Uniform on purpose (T-A8, B-F9-001): a run id the member does not own is
 * answered exactly like one that does not exist, so it cannot be probed for
 * existence, and no report is persisted against it.
 */
function runNotFound(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 404,
    type: 'run-not-found',
    code: 'RUN_NOT_FOUND',
    title: 'Not Found',
    detail: 'The requested run was not found.',
  });
}

/**
 * The answer for a report whose run log the caller may not read.
 *
 * Also uniform: a run id the member does not own is answered exactly like one
 * that was never recorded, so it cannot be probed for existence.
 */
function runLogNotFound(): ProblemDetailsException {
  return new ProblemDetailsException({
    status: 404,
    type: 'run-log-not-found',
    code: 'RUN_LOG_NOT_FOUND',
    title: 'Not Found',
    detail: 'The run log of the requested report was not found.',
  });
}

export interface ProblemReportsDependencies {
  readonly reports: ProblemReportRepository;
  readonly places: PlacesService;
  /** Who a run belongs to. The server's own record, never a request value. */
  readonly runs: PlanningRunRepository;
  /** The telemetry stream the run's events were written to. */
  readonly telemetry: TelemetryStore;
}

/** A stored report, and whether this call is what stored it. */
export interface SubmitResult {
  readonly report: ProblemReportEntry;
  readonly created: boolean;
}

/**
 * Problem reports of the signed-in member.
 *
 * Every method takes the member from the caller, which the controller reads
 * from the verified token. No method accepts a member id from input, so there
 * is no path by which one member can read or write another's reports.
 *
 * The place is checked against the dataset: a report about a place that does
 * not exist would be evidence of nothing. A run id, when given, is checked
 * against the server's own run-ownership record before anything is stored
 * (T-A8, B-F9-001): a fabricated id or another member's id is refused with
 * the same 404, so a report can only ever point at a run the reporter owns.
 * The `placeId` itself is bound only to the dataset at submit time — the
 * product keeps no persisted per-run place list to bind it against, so
 * run membership of the place is not claimed beyond existence.
 */
export class ProblemReportsService {
  constructor(private readonly dependencies: ProblemReportsDependencies) {}

  async list(
    userId: string,
    filter: ProblemReportFilter = {},
  ): Promise<ProblemReportList> {
    const items = await this.dependencies.reports.listByReporter(
      userId,
      filter,
    );

    return { items, total: items.length };
  }

  /**
   * Stores one report.
   *
   * The same report twice is not an error and does not create a second row:
   * the answer says whether this call created it, so the UI can say "already
   * reported" instead of pretending a duplicate was stored.
   */
  async submit(
    userId: string,
    input: {
      readonly placeId: string;
      readonly category: ProblemReportEntry['category'];
      readonly detail: string;
      readonly runId: string | null;
    },
  ): Promise<SubmitResult> {
    if ((await this.dependencies.places.findById(input.placeId)) === null) {
      throw placeNotFound();
    }

    // The run is the server's fact, not the client's word: only a run this
    // member started may be referenced. Checked before any write, so a
    // refused association persists nothing.
    if (
      input.runId !== null &&
      !(await this.dependencies.runs.isOwnedBy(input.runId, userId))
    ) {
      throw runNotFound();
    }

    const stored = await this.dependencies.reports.create({
      reporterId: userId,
      placeId: input.placeId,
      category: input.category,
      detail: input.detail,
      runId: input.runId,
    });

    return { report: stored.entry, created: stored.created };
  }

  /**
   * The safe log of the run one of the member's own reports points at.
   *
   * Three checks, all server-side, in this order:
   *
   * 1. the report exists **and** belongs to the caller (otherwise 404, the same
   *    answer as an unknown id);
   * 2. the report has a run id (a report from the place page has none, so there
   *    is nothing to open);
   * 3. the run is recorded as the caller's own (otherwise 404, the same answer
   *    as a run that was never recorded).
   *
   * Only then is the telemetry stream read, and only this run's events are
   * kept. The result is the narrow view of `buildReporterRunLog`, never the
   * operator view: no raw events, no attributes bag, no prompt or tool output.
   */
  async runLog(userId: string, reportId: string): Promise<ReporterRunLogView> {
    const report = await this.dependencies.reports.findById(userId, reportId);

    if (report === null) {
      throw reportNotFound();
    }

    if (report.runId === null) {
      throw runLogNotFound();
    }

    // Ownership of the run is the stored fact, not the id the report carries:
    // a member could otherwise be handed a report naming someone else's run.
    if (!(await this.dependencies.runs.isOwnedBy(report.runId, userId))) {
      throw runLogNotFound();
    }

    const read = await this.dependencies.telemetry.read();

    return buildReporterRunLog({
      reportId: report.id,
      runId: report.runId,
      events: read.events,
      available: read.error === null,
      dataUpdatedAt: read.modifiedAt,
    });
  }
}
