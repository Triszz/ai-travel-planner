import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import type { PlacesService } from '../places/places.service.js';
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

export interface ProblemReportsDependencies {
  readonly reports: ProblemReportRepository;
  readonly places: PlacesService;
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
 * not exist would be evidence of nothing. The run id, when given, is stored as
 * the client sent it: a run is not a database row, so the server cannot prove
 * it exists, and it is never used for authorization or to reach another
 * member's data. It is only a correlation label for the run log.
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

    const stored = await this.dependencies.reports.create({
      reporterId: userId,
      placeId: input.placeId,
      category: input.category,
      detail: input.detail,
      runId: input.runId,
    });

    return { report: stored.entry, created: stored.created };
  }
}
