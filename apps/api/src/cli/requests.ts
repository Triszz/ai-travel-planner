/**
 * The request file of a CLI run.
 *
 * One JSON request per line, in the format `travel-eval/README.md` publishes
 * (*Requests*). The parser mirrors the evaluator's own request validation
 * (`eval.mjs` `loadRequests`): a request the evaluator would reject is rejected
 * here too, with its line number, before the agent spends a single call on it.
 *
 * Nothing is defaulted. A missing `hours`, `startingPoint` or `budget` is an
 * error, never an unlimited budget or an all-day window: the agent's rules
 * cannot be honest about a request that never said what it wanted.
 */

export interface RequestMember {
  readonly id: string;
  readonly cap: number | null;
}

export type RequestBudget =
  | { readonly kind: 'individual'; readonly amount: number }
  | {
      readonly kind: 'group';
      readonly total: number;
      readonly members: readonly RequestMember[];
    };

export interface TravelRequest {
  readonly id: string;
  readonly asOf: string;
  readonly dates: readonly string[];
  readonly hours: { readonly from: string; readonly to: string };
  readonly startingPoint: string;
  readonly budget: RequestBudget;
  readonly interests: Readonly<Record<string, readonly string[]>>;
  /** 1-based line in the requests file, for a readable error. */
  readonly line: number;
}

export type ParsedRequests =
  | { readonly ok: true; readonly requests: readonly TravelRequest[] }
  | {
      readonly ok: false;
      /** `line` is null when the file as a whole is unusable. */
      readonly line: number | null;
      readonly message: string;
    };

/** The member ids the evaluator expects in a plan for this request. */
export function requestMemberIds(request: TravelRequest): string[] {
  return request.budget.kind === 'individual'
    ? ['me']
    : request.budget.members.map((member) => member.id);
}

export function requestMemberCaps(
  request: TravelRequest,
): ReadonlyMap<string, number | null> {
  return request.budget.kind === 'individual'
    ? new Map([['me', null]])
    : new Map(request.budget.members.map((member) => [member.id, member.cap]));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMoney(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isRealDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00Z`);

  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function isClock(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{2}:\d{2}$/.test(value)) {
    return false;
  }

  const [hour, minute] = value.split(':').map(Number) as [number, number];

  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59;
}

function minutes(clock: string): number {
  const [hour, minute] = clock.split(':').map(Number) as [number, number];

  return hour * 60 + minute;
}

/** Parses one request line, or explains why it is not a request. */
export function parseRequest(raw: unknown): string | TravelRequest {
  if (!isRecord(raw)) {
    return 'a request must be a JSON object';
  }

  if (typeof raw.id !== 'string' || raw.id.length === 0) {
    return '"id" must be a non-empty string';
  }

  const id = raw.id;

  if (!isRealDate(raw.asOf)) {
    return `${id}: "asOf" must be a real date, YYYY-MM-DD`;
  }

  if (
    !Array.isArray(raw.dates) ||
    raw.dates.length === 0 ||
    !raw.dates.every(isRealDate)
  ) {
    return `${id}: "dates" must be a non-empty list of real dates`;
  }

  const dates = [...new Set(raw.dates as string[])] as string[];

  if (
    !isRecord(raw.hours) ||
    !isClock(raw.hours.from) ||
    !isClock(raw.hours.to)
  ) {
    return `${id}: "hours" must be {"from":"HH:MM","to":"HH:MM"}`;
  }

  if (minutes(raw.hours.from) >= minutes(raw.hours.to)) {
    return `${id}: "hours.from" must be before "hours.to"`;
  }

  if (typeof raw.startingPoint !== 'string' || raw.startingPoint.length === 0) {
    return `${id}: "startingPoint" must be a place id`;
  }

  const budget = raw.budget;

  if (!isRecord(budget)) {
    return `${id}: "budget" must be an object`;
  }

  let parsedBudget: RequestBudget;

  if (budget.kind === 'individual') {
    if (!isMoney(budget.amount)) {
      return `${id}: an individual budget needs "amount", whole VND`;
    }

    parsedBudget = { kind: 'individual', amount: budget.amount };
  } else if (budget.kind === 'group') {
    if (!isMoney(budget.total)) {
      return `${id}: a group budget needs "total", whole VND`;
    }

    if (!Array.isArray(budget.members) || budget.members.length === 0) {
      return `${id}: a group budget needs "members"`;
    }

    const members: RequestMember[] = [];

    for (const member of budget.members) {
      if (
        !isRecord(member) ||
        typeof member.id !== 'string' ||
        member.id.length === 0
      ) {
        return `${id}: each member needs an "id"`;
      }

      if (
        member.cap !== undefined &&
        member.cap !== null &&
        !isMoney(member.cap)
      ) {
        return `${id}: a member "cap" must be whole VND when set`;
      }

      members.push({
        id: member.id,
        cap:
          member.cap === undefined || member.cap === null ? null : member.cap,
      });
    }

    if (new Set(members.map((member) => member.id)).size !== members.length) {
      return `${id}: member ids must be different`;
    }

    parsedBudget = { kind: 'group', total: budget.total, members };
  } else {
    return `${id}: "budget.kind" must be individual or group`;
  }

  const memberIds =
    parsedBudget.kind === 'individual'
      ? ['me']
      : parsedBudget.members.map((member) => member.id);

  if (!isRecord(raw.interests)) {
    return `${id}: "interests" must map each member to a list`;
  }

  const interests: Record<string, readonly string[]> = {};

  for (const memberId of memberIds) {
    const list = raw.interests[memberId];

    if (
      !Array.isArray(list) ||
      !list.every((entry) => typeof entry === 'string')
    ) {
      return `${id}: "interests.${memberId}" must be a list of strings`;
    }

    interests[memberId] = [...(list as string[])];
  }

  return {
    id,
    asOf: raw.asOf,
    dates,
    hours: { from: raw.hours.from, to: raw.hours.to },
    startingPoint: raw.startingPoint,
    budget: parsedBudget,
    interests,
    line: 0,
  };
}

/** Parses a whole requests file. Blank lines are ignored. */
export function parseRequestsFile(content: string): ParsedRequests {
  const requests: TravelRequest[] = [];
  const seen = new Set<string>();
  const lines = content.split(/\r?\n/);

  for (const [index, line] of lines.entries()) {
    const text = line.trim();

    if (text === '') {
      continue;
    }

    let raw: unknown;

    try {
      raw = JSON.parse(text) as unknown;
    } catch (error) {
      return {
        ok: false,
        line: index + 1,
        message: `not valid JSON (${(error as Error).message})`,
      };
    }

    const parsed = parseRequest(raw);

    if (typeof parsed === 'string') {
      return { ok: false, line: index + 1, message: parsed };
    }

    if (seen.has(parsed.id)) {
      return {
        ok: false,
        line: index + 1,
        message: `request id ${JSON.stringify(parsed.id)} appears twice`,
      };
    }

    seen.add(parsed.id);
    requests.push({ ...parsed, line: index + 1 });
  }

  if (requests.length === 0) {
    return { ok: false, line: null, message: 'the requests file is empty' };
  }

  return { ok: true, requests };
}
