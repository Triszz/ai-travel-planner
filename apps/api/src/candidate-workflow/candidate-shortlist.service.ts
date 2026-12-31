import { createHash, randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import { buildParticipantAliases } from '../agent/domain/member-aliases.js';
import { GROUP_STORE, type GroupStore } from '../groups/group.store.js';
import { shortlistProblem } from './candidate-shortlist.problem.js';
import {
  IdempotencyFingerprintConflictError,
  LEDGER_LEASE,
  type CandidateItemRecord,
  type CandidateShortlistRecord,
  type CandidateShortlistWithItems,
} from './persistence.types.js';
import type { IdempotencyRepository } from './repositories/idempotency.port.js';
import { idempotencyScope } from './repositories/prisma/prisma-mappers.js';
import type {
  CandidateItemRepository,
  CandidateShortlistRepository,
} from './repositories/repository.interfaces.js';
import {
  CANDIDATE_ITEM_REPOSITORY,
  CANDIDATE_SHORTLIST_REPOSITORY,
  IDEMPOTENCY_REPOSITORY,
} from './repositories/repository.tokens.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STRONG_ETAG =
  /^"shortlist-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"$/;
const IDEMPOTENCY_KEY = /^[\x20-\x7e]{1,128}$/;
const CONFIRM_ENDPOINT = 'POST /api/v1/planning-runs/:runId/shortlist/confirm';
const IDEMPOTENCY_TTL_MS = 86_400_000;
const MIN_SELECTED = 8;
const MAX_SELECTED = 12;

export type Header = string | string[] | undefined;
type ShortlistAction = 'remove' | 'pin' | 'restore';

interface ShortlistOperation {
  readonly candidateId: string;
  readonly action: ShortlistAction;
}

export interface ShortlistResult {
  readonly etag: string;
  readonly body: unknown;
}

export interface ConfirmationResult extends ShortlistResult {
  readonly status: number;
  readonly replayed: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/// `"shortlist-<uuid>"`, where the uuid is derived from id and version: every
/// committed change yields a new validator.
function etagOf(shortlist: CandidateShortlistRecord): string {
  const hex = createHash('sha256')
    .update(`${shortlist.id}:${shortlist.version}`)
    .digest('hex');
  const uuid = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
  return `"shortlist-${uuid}"`;
}

function viewOf({ shortlist, items }: CandidateShortlistWithItems) {
  return {
    runId: shortlist.runId,
    shortlistId: shortlist.id,
    status: shortlist.status,
    stage: shortlist.stage,
    version: shortlist.version,
    etag: etagOf(shortlist),
    confirmedAt: shortlist.confirmedAt?.toISOString() ?? null,
    shortlist: {
      count: items.length,
      candidates: items.map((item) => ({
        candidateId: item.candidateId,
        placeId: item.placeId,
        ordinal: item.ordinal,
        selection: item.selection,
        pinned: item.pinned,
        scores: item.scores,
        reasoning: item.reasoning,
        provenance: item.provenance,
      })),
    },
  };
}

export function resultOf(data: CandidateShortlistWithItems): ShortlistResult {
  return { etag: etagOf(data.shortlist), body: viewOf(data) };
}

export function assertRunId(runId: string): void {
  if (!UUID.test(runId)) {
    shortlistProblem(400, 'INVALID_RUN_ID', 'runId must be a UUID.');
  }
}

function assertKnownFields(
  value: Record<string, unknown>,
  allowed: readonly string[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      shortlistProblem(
        400,
        'UNKNOWN_FIELD',
        `Unknown field ${JSON.stringify(key)}.`,
      );
    }
  }
}

export function parseBody(
  body: unknown,
  allowed: readonly string[],
): Record<string, unknown> {
  if (!isRecord(body)) {
    shortlistProblem(
      400,
      'INVALID_REQUEST_BODY',
      'The request body must be a JSON object.',
    );
  }
  assertKnownFields(body, allowed);
  return body;
}

function parseIfMatch(header: Header): string {
  if (header === undefined) {
    shortlistProblem(
      428,
      'PRECONDITION_REQUIRED',
      'The If-Match header is required.',
    );
  }
  if (typeof header !== 'string' || !STRONG_ETAG.test(header)) {
    shortlistProblem(
      400,
      'INVALID_IF_MATCH',
      'If-Match must contain exactly one supported strong shortlist ETag.',
    );
  }
  return header;
}

export function parseIdempotencyKey(header: Header): string {
  if (typeof header !== 'string' || !IDEMPOTENCY_KEY.test(header)) {
    shortlistProblem(
      400,
      'INVALID_IDEMPOTENCY_KEY',
      'Idempotency-Key must contain 1 to 128 printable ASCII characters.',
    );
  }
  return header;
}

function parseOperations(value: unknown): ShortlistOperation[] {
  if (!Array.isArray(value) || value.length === 0) {
    shortlistProblem(
      400,
      'INVALID_SHORTLIST_OPERATION',
      'operations must be a non-empty array.',
    );
  }
  return value.map((operation: unknown): ShortlistOperation => {
    if (!isRecord(operation)) {
      shortlistProblem(
        400,
        'INVALID_SHORTLIST_OPERATION',
        'Each operation must be an object.',
      );
    }
    assertKnownFields(operation, ['candidateId', 'action']);
    const { candidateId, action } = operation;
    if (
      typeof candidateId !== 'string' ||
      (action !== 'remove' && action !== 'pin' && action !== 'restore')
    ) {
      shortlistProblem(
        400,
        'INVALID_SHORTLIST_OPERATION',
        'Each operation needs a candidateId and an action of remove, pin or restore.',
      );
    }
    return { candidateId, action };
  });
}

function notFound(): never {
  shortlistProblem(
    404,
    'SHORTLIST_NOT_FOUND',
    'The requested shortlist was not found.',
  );
}

export function inProgress(): never {
  shortlistProblem(
    409,
    'IDEMPOTENCY_REQUEST_IN_PROGRESS',
    'A request with this Idempotency-Key is still in progress.',
    { 'Retry-After': '1' },
  );
}

function assertCurrent(
  shortlist: CandidateShortlistRecord,
  ifMatch: string,
): void {
  const current = etagOf(shortlist);
  if (ifMatch !== current) {
    shortlistProblem(
      412,
      'SHORTLIST_VERSION_CONFLICT',
      'The shortlist has changed. Reload it and try again.',
      { ETag: current },
    );
  }
}

function covers(
  value: unknown,
  aliases: readonly string[],
  valid: (entry: unknown) => boolean,
): boolean {
  return (
    isRecord(value) &&
    Object.keys(value).length === aliases.length &&
    aliases.every((alias) => Object.hasOwn(value, alias) && valid(value[alias]))
  );
}

function assertConfirmable(
  items: readonly CandidateItemRecord[],
  aliases: readonly string[],
): void {
  const selected = items.filter((item) => item.selection);
  if (selected.length < MIN_SELECTED || selected.length > MAX_SELECTED) {
    shortlistProblem(
      422,
      'SHORTLIST_INVALID',
      `A confirmed shortlist must contain ${MIN_SELECTED} to ${MAX_SELECTED} selected candidates.`,
    );
  }
  const complete = selected.every(
    (item) =>
      covers(
        item.scores,
        aliases,
        (score) =>
          Number.isInteger(score) &&
          (score as number) >= 0 &&
          (score as number) <= 10,
      ) &&
      covers(
        item.reasoning,
        aliases,
        (text) => typeof text === 'string' && text.trim().length > 0,
      ),
  );
  if (!complete) {
    shortlistProblem(
      422,
      'SHORTLIST_INVALID',
      'Every selected candidate needs one score and one reasoning per active member.',
    );
  }
}

@Injectable()
export class CandidateShortlistService {
  constructor(
    @Inject(CANDIDATE_SHORTLIST_REPOSITORY)
    private readonly shortlists: CandidateShortlistRepository,
    @Inject(CANDIDATE_ITEM_REPOSITORY)
    private readonly items: CandidateItemRepository,
    @Inject(IDEMPOTENCY_REPOSITORY)
    private readonly idempotency: IdempotencyRepository,
    @Inject(GROUP_STORE)
    private readonly groups: GroupStore,
  ) {}

  async get(userId: string, runId: string): Promise<ShortlistResult> {
    assertRunId(runId);
    await this.authorize(userId, runId);
    return resultOf((await this.shortlists.loadWithItems(runId)) ?? notFound());
  }

  async patch(
    userId: string,
    runId: string,
    ifMatchHeader: Header,
    rawBody: unknown,
  ): Promise<ShortlistResult> {
    assertRunId(runId);
    const ifMatch = parseIfMatch(ifMatchHeader);
    const operations = parseOperations(
      parseBody(rawBody, ['operations']).operations,
    );
    await this.authorize(userId, runId);

    return this.shortlists.inTransaction(async (client) => {
      const { shortlist, items } = await this.lock(client, runId);
      if (shortlist.status !== 'READY') {
        shortlistProblem(
          409,
          'SHORTLIST_STATE_CONFLICT',
          'The shortlist is not editable.',
        );
      }
      assertCurrent(shortlist, ifMatch);

      // Resolve every operation before the first write.
      const changes = new Map<
        string,
        { selection: boolean; pinned?: boolean }
      >();
      for (const { candidateId, action } of operations) {
        if (!items.some((item) => item.candidateId === candidateId)) {
          shortlistProblem(
            400,
            'INVALID_SHORTLIST_OPERATION',
            'An operation names a candidate outside this shortlist.',
          );
        }
        changes.set(candidateId, {
          ...changes.get(candidateId),
          selection: action !== 'remove',
          ...(action === 'pin' ? { pinned: true } : {}),
        });
      }

      let expectedVersion = shortlist.version;
      for (const [candidateId, change] of changes) {
        await this.items.updateSelectionAndPin(
          { candidateId, expectedVersion, ...change },
          client,
        );
        expectedVersion += 1;
      }
      return resultOf(
        (await this.shortlists.loadWithItems(runId, client)) ?? notFound(),
      );
    });
  }

  /// Confirmation 1: `READY -> CONFIRMED`.
  ///
  /// The shortlist row lock is taken first, so confirmations of one run are
  /// serialized. The claim, the transition and the stored response commit
  /// together: a rejected request leaves no idempotency record behind.
  async confirm(
    userId: string,
    runId: string,
    ifMatchHeader: Header,
    keyHeader: Header,
    rawBody: unknown,
  ): Promise<ConfirmationResult> {
    assertRunId(runId);
    const ifMatch = parseIfMatch(ifMatchHeader);
    const idempotencyKey = parseIdempotencyKey(keyHeader);
    parseBody(rawBody, []);
    const aliases = await this.authorize(userId, runId);

    const scope = idempotencyScope(userId, CONFIRM_ENDPOINT, idempotencyKey);
    // If-Match already identifies the version, and so the attempt, the client
    // saw. The current values are left out because they move on after success.
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([CONFIRM_ENDPOINT, runId.toLowerCase(), ifMatch]))
      .digest('hex');
    const workerId = randomUUID();

    try {
      return await this.shortlists.inTransaction(async (client) => {
        const { shortlist, items } = await this.lock(client, runId);

        if ((await this.idempotency.lockByScope(client, scope)) !== null) {
          const existing = await this.idempotency.assertFingerprint(
            scope,
            fingerprint,
            client,
          );
          if (existing.status !== 'completed') inProgress();
          return {
            status: existing.responseStatus ?? 200,
            etag: (existing.responseBody as { etag: string }).etag,
            body: existing.responseBody,
            replayed: true,
          };
        }

        if (shortlist.confirmedAt !== null) {
          shortlistProblem(
            409,
            'SHORTLIST_ALREADY_CONFIRMED',
            'The shortlist has already been confirmed.',
          );
        }
        if (shortlist.status !== 'READY') {
          shortlistProblem(
            409,
            'SHORTLIST_STATE_CONFLICT',
            'The shortlist is not ready for confirmation.',
          );
        }
        assertCurrent(shortlist, ifMatch);
        assertConfirmable(items, aliases);

        const now = new Date();
        const claimed = await this.idempotency.claim(
          {
            ownerId: userId,
            endpoint: CONFIRM_ENDPOINT,
            idempotencyKey,
            runId: shortlist.runId,
            fingerprint,
            workerId,
            leaseExpiresAt: new Date(now.getTime() + LEDGER_LEASE.LEASE_MS),
            expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
          },
          client,
        );
        if (claimed.workerId !== workerId) inProgress();

        const confirmed = await this.shortlists.recordConfirmation(
          {
            runId: shortlist.runId,
            expectedVersion: shortlist.version,
            status: 'CONFIRMED',
            confirmedAt: now,
            confirmedBy: userId,
          },
          client,
        );
        const result = resultOf({ shortlist: confirmed, items });
        await this.idempotency.complete(
          {
            scope,
            workerId,
            responseStatus: 200,
            responseBody: result.body,
            resultRef: String(confirmed.version),
          },
          client,
        );
        return { ...result, status: 200, replayed: false };
      });
    } catch (error) {
      if (error instanceof IdempotencyFingerprintConflictError) {
        shortlistProblem(
          409,
          'IDEMPOTENCY_KEY_REUSED',
          'This Idempotency-Key was already used for a different request.',
        );
      }
      throw error;
    }
  }

  /// Owner-only, and an active member when the run belongs to a group. Every
  /// refusal is the same 404. Returns the aliases collection scored.
  async authorize(userId: string, runId: string): Promise<string[]> {
    const shortlist = await this.shortlists.findByRunId(runId);
    if (shortlist === null || shortlist.ownerId !== userId) notFound();
    if (shortlist.groupId === null) {
      return [...buildParticipantAliases(userId, []).keys()];
    }
    const members =
      (await this.groups.findById(shortlist.groupId))?.members ?? [];
    if (
      !members.some(
        (member) => member.userId === userId && member.status === 'active',
      )
    ) {
      notFound();
    }
    return [...buildParticipantAliases(userId, members).keys()];
  }

  /// Locks the shortlist row inside `client`'s transaction and loads it.
  async lock(
    client: unknown,
    runId: string,
  ): Promise<CandidateShortlistWithItems> {
    if ((await this.shortlists.lockByRunId(client, runId)) === null) {
      notFound();
    }
    return (await this.shortlists.loadWithItems(runId, client)) ?? notFound();
  }
}
