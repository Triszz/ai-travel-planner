import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

// These runs use fake model ids that no price table lists, and must not spend
// (or depend on) the deployment's budget: the process ledger is replaced by an
// uncapped one for this file only.
vi.mock('../observability/spend-cap.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../observability/spend-cap.js')>();

  return {
    ...actual,
    processSpendLedger: () =>
      actual.createSpendLedger({
        capMicros: 0,
        currency: 'USD',
        whenCostUnknown: 'allow',
        source: 'test',
      }),
  };
});

import type {
  ModelProvider,
  ModelRequest,
  ModelResponse,
} from '../agent/port/model-provider.js';
import { runCli } from './agent-run.cli.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

/** A model that replays a script and records the requests it received. */
function fakeModel(script: ModelResponse[]): {
  provider: ModelProvider;
  requests: ModelRequest[];
} {
  const requests: ModelRequest[] = [];
  let index = 0;

  return {
    requests,
    provider: {
      id: 'fake:cli',
      complete: async (request) => {
        requests.push(request);

        const next = script[index] ?? {
          kind: 'final',
          content: '{"days":[]}',
        };

        index += 1;

        return next;
      },
    },
  };
}

function hours(): Record<string, string[][]> {
  const all: Record<string, string[][]> = {};

  for (const day of ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']) {
    all[day] = [['08:00', '22:00']];
  }

  return all;
}

const place = {
  id: 'p001',
  name: 'Museum',
  name_en: 'Museum',
  category: 'museum',
  category_vi: 'Bảo tàng',
  district: 'Quận 1',
  address: '1 Street',
  lat: 10.7,
  lon: 106.7,
  coord_precision: 'poi',
  description: 'A museum',
  indoor_outdoor: 'indoor',
  ticket_price_vnd: 0,
  price_level: 2,
  typical_duration_min: 60,
  opening_hours: hours(),
  opening_hours_note: null,
  interests: ['history'],
  sources: [{ url: 'https://example.com', covers: ['hours'] }],
};

const menu = [
  {
    item_id: 'p001-1',
    place_id: 'p001',
    name: 'Vào cửa',
    kind: 'ticket',
    price_vnd: 50000,
  },
  // A free item, so a member can choose something without adding cost.
  {
    item_id: 'p001-2',
    place_id: 'p001',
    name: 'Bản đồ',
    kind: 'service',
    price_vnd: 0,
  },
];

const travel = { place_ids: ['p001'], minutes: [[0]] };

const weather = {
  days: {
    '2026-12-19': { holiday: null, rain: Array.from({ length: 24 }, () => 5) },
  },
};

const request = {
  id: 'r01',
  asOf: '2026-12-14',
  dates: ['2026-12-19'],
  hours: { from: '09:00', to: '21:00' },
  startingPoint: 'p001',
  budget: { kind: 'individual', amount: 300000 },
  interests: { me: ['history'] },
};

const groupRequest = {
  id: 'r02',
  asOf: '2026-12-14',
  dates: ['2026-12-19'],
  hours: { from: '09:00', to: '21:00' },
  startingPoint: 'p001',
  budget: {
    kind: 'group',
    total: 900000,
    members: [
      { id: 'm1', cap: 200000 },
      { id: 'm2', cap: 400000 },
      { id: 'm3' },
    ],
  },
  interests: { m1: ['art'], m2: ['food'], m3: ['shopping'] },
};

const draft = JSON.stringify({
  days: [
    {
      date: '2026-12-19',
      stops: [
        {
          placeId: 'p001',
          startAt: '2026-12-19T10:00:00+07:00',
          endAt: '2026-12-19T11:00:00+07:00',
          selectedItems: [{ itemId: 'p001-1', quantity: 1, memberIds: ['me'] }],
        },
      ],
    },
  ],
});

async function workspace(
  requests: unknown[],
  options: { withWeather?: boolean } = {},
): Promise<{ data: string; requests: string; out: string }> {
  const root = await mkdtemp(join(tmpdir(), 'atp-m7-run-'));

  temporaryDirectories.push(root);

  const data = join(root, 'data');
  const requestsPath = join(root, 'requests.jsonl');
  const out = join(root, 'out');

  await (await import('node:fs/promises')).mkdir(data, { recursive: true });
  await writeFile(join(data, 'places.json'), JSON.stringify([place]), 'utf8');
  await writeFile(join(data, 'menu_items.json'), JSON.stringify(menu), 'utf8');
  await writeFile(
    join(data, 'travel_time_matrix.json'),
    JSON.stringify(travel),
    'utf8',
  );

  if (options.withWeather !== false) {
    await writeFile(
      join(data, 'weather.json'),
      JSON.stringify(weather),
      'utf8',
    );
  }

  await writeFile(
    requestsPath,
    `${requests.map((entry) => JSON.stringify(entry)).join('\n')}\n`,
    'utf8',
  );

  return { data, requests: requestsPath, out };
}

async function readLines(path: string): Promise<Record<string, unknown>[]> {
  const content = await readFile(path, 'utf8');

  return content
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function argv(paths: {
  data: string;
  requests: string;
  out: string;
}): string[] {
  return [
    '--data',
    paths.data,
    '--requests',
    paths.requests,
    '--out',
    paths.out,
  ];
}

describe('agent:run', () => {
  it('RN-01: one request produces one plan line, correlated to its request', async () => {
    const paths = await workspace([request]);
    const model = fakeModel([{ kind: 'final', content: draft }]);

    const code = await runCli({ argv: argv(paths), model: model.provider });

    expect(code).toBe(0);

    const plans = await readLines(join(paths.out, 'plans.jsonl'));

    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({ requestId: 'r01', toolCalls: 0 });
    expect(plans[0]?.stops).toHaveLength(1);
  });

  it('RN-02: perPersonCost is the backend’s own arithmetic', async () => {
    const paths = await workspace([request]);
    const model = fakeModel([{ kind: 'final', content: draft }]);

    await runCli({ argv: argv(paths), model: model.provider });

    const [plan] = await readLines(join(paths.out, 'plans.jsonl'));

    // One member, one 50,000 VND item, once.
    expect(plan?.perPersonCost).toEqual({ me: 50000 });
  });

  it('RN-03: a group request costs every member', async () => {
    const paths = await workspace([groupRequest]);
    const model = fakeModel([
      {
        kind: 'final',
        content: JSON.stringify({
          days: [
            {
              date: '2026-12-19',
              stops: [
                {
                  placeId: 'p001',
                  startAt: '2026-12-19T10:00:00+07:00',
                  endAt: '2026-12-19T11:00:00+07:00',
                  selectedItems: [
                    // `me` is the caller (request member m1); the first
                    // non-caller alias `m1` is request member m2.
                    { itemId: 'p001-1', quantity: 1, memberIds: ['me', 'm1'] },
                    // m3 must choose something too (NO_ITEM), and a free item
                    // keeps the cost assertions about the paid one.
                    { itemId: 'p001-2', quantity: 1, memberIds: ['m2'] },
                  ],
                },
              ],
            },
          ],
        }),
      },
    ]);

    await runCli({ argv: argv(paths), model: model.provider });

    const [plan] = await readLines(join(paths.out, 'plans.jsonl'));
    const stops = plan?.stops as { items: { for: string[] }[] }[];

    expect(plan?.perPersonCost).toEqual({ m1: 50000, m2: 50000, m3: 0 });
    expect(stops[0]?.items[0]?.for).toEqual(['m1', 'm2']);
  });

  it('RN-04: the tool log is the real call sequence, with the arguments the model sent', async () => {
    const paths = await workspace([request]);
    const model = fakeModel([
      {
        kind: 'tool-calls',
        calls: [
          { id: 'c1', name: 'get_weather', arguments: { date: '2026-12-19' } },
          { id: 'c2', name: 'get_menu', arguments: { place: 'p001' } },
        ],
      },
      { kind: 'final', content: draft },
    ]);

    await runCli({ argv: argv(paths), model: model.provider });

    const log = await readLines(join(paths.out, 'tool-log.jsonl'));

    expect(log.map((line) => [line.seq, line.tool, line.args])).toEqual([
      [1, 'get_weather', { date: '2026-12-19' }],
      [2, 'get_menu', { place: 'p001' }],
    ]);
    expect(log.every((line) => line.requestId === 'r01')).toBe(true);
    expect(log.every((line) => line.ok === true)).toBe(true);
    expect(log.map((line) => line.outcome)).toEqual(['ok', 'ok']);
  });

  it('RN-05: a tool the model never called never appears in the log', async () => {
    const paths = await workspace([request]);
    const model = fakeModel([{ kind: 'final', content: draft }]);

    await runCli({ argv: argv(paths), model: model.provider });

    const log = await readLines(join(paths.out, 'tool-log.jsonl'));

    expect(log).toEqual([]);
  });

  it('RN-06: a failed tool call is logged as failed, never as ok', async () => {
    const paths = await workspace([request]);
    const model = fakeModel([
      {
        kind: 'tool-calls',
        calls: [{ id: 'c1', name: 'get_menu', arguments: { place: 'p999' } }],
      },
      { kind: 'final', content: draft },
    ]);

    await runCli({ argv: argv(paths), model: model.provider });

    const [line] = await readLines(join(paths.out, 'tool-log.jsonl'));

    expect(line).toMatchObject({
      tool: 'get_menu',
      ok: false,
      code: 'NOT_FOUND',
      outcome: 'error',
    });
  });

  it('RN-07: the plan states the same number of tool calls as the log has lines', async () => {
    const paths = await workspace([request]);
    const model = fakeModel([
      {
        kind: 'tool-calls',
        calls: [
          { id: 'c1', name: 'get_weather', arguments: { date: '2026-12-19' } },
        ],
      },
      { kind: 'final', content: draft },
    ]);

    await runCli({ argv: argv(paths), model: model.provider });

    const [plan] = await readLines(join(paths.out, 'plans.jsonl'));
    const log = await readLines(join(paths.out, 'tool-log.jsonl'));

    expect(plan?.toolCalls).toBe(log.length);
  });

  it('RN-08: two requests produce two plans, in file order', async () => {
    const paths = await workspace([request, groupRequest]);
    // The group draft must satisfy the group's rules (every member chooses an
    // item), otherwise the second run is incomplete and correctly has no plan.
    const groupDraft = JSON.stringify({
      days: [
        {
          date: '2026-12-19',
          stops: [
            {
              placeId: 'p001',
              startAt: '2026-12-19T10:00:00+07:00',
              endAt: '2026-12-19T11:00:00+07:00',
              selectedItems: [
                { itemId: 'p001-1', quantity: 1, memberIds: ['me', 'm1'] },
                { itemId: 'p001-2', quantity: 1, memberIds: ['m2'] },
              ],
            },
          ],
        },
      ],
    });
    const model = fakeModel([
      { kind: 'final', content: draft },
      { kind: 'final', content: groupDraft },
    ]);

    await runCli({ argv: argv(paths), model: model.provider });

    const plans = await readLines(join(paths.out, 'plans.jsonl'));

    expect(plans.map((plan) => plan.requestId)).toEqual(['r01', 'r02']);
  });

  it('RN-09: a request whose draft is not a schedule is recorded as failed, with no plan', async () => {
    const paths = await workspace([request]);
    const model = fakeModel([{ kind: 'final', content: '{"days": "nope"}' }]);

    const code = await runCli({ argv: argv(paths), model: model.provider });

    const plans = await readLines(join(paths.out, 'plans.jsonl'));
    const summary = JSON.parse(
      await readFile(join(paths.out, 'run-summary.json'), 'utf8'),
    ) as { failed: { requestId: string }[] };

    expect(plans).toEqual([]);
    expect(summary.failed[0]?.requestId).toBe('r01');
    expect(code).toBe(1);
  });

  it('RN-10: a plan naming a place outside the data folder is never written', async () => {
    const paths = await workspace([request]);
    const model = fakeModel([
      {
        kind: 'final',
        content: JSON.stringify({
          days: [
            {
              date: '2026-12-19',
              stops: [
                {
                  placeId: 'p999',
                  startAt: '2026-12-19T10:00:00+07:00',
                  endAt: '2026-12-19T11:00:00+07:00',
                  selectedItems: [],
                },
              ],
            },
          ],
        }),
      },
    ]);

    await runCli({ argv: argv(paths), model: model.provider });

    expect(await readLines(join(paths.out, 'plans.jsonl'))).toEqual([]);
  });

  it('RN-11: malformed JSONL stops the run before any model call', async () => {
    const paths = await workspace([request]);

    await writeFile(join(paths.requests), '{not json}\n', 'utf8');

    const model = fakeModel([{ kind: 'final', content: draft }]);
    const code = await runCli({ argv: argv(paths), model: model.provider });

    expect(code).toBe(2);
    expect(model.requests).toHaveLength(0);
  });

  it('RN-12: a missing data folder stops the run with a non-zero code', async () => {
    const paths = await workspace([request]);
    const model = fakeModel([{ kind: 'final', content: draft }]);

    const code = await runCli({
      argv: [
        '--data',
        join(paths.data, 'missing'),
        '--requests',
        paths.requests,
        '--out',
        paths.out,
      ],
      model: model.provider,
    });

    expect(code).toBe(2);
  });

  it('RN-13: --limit processes only the first requests', async () => {
    const paths = await workspace([request, groupRequest]);
    const model = fakeModel([
      { kind: 'final', content: draft },
      { kind: 'final', content: draft },
    ]);

    await runCli({
      argv: [...argv(paths), '--limit', '1'],
      model: model.provider,
    });

    expect(
      (await readLines(join(paths.out, 'plans.jsonl'))).map(
        (plan) => plan.requestId,
      ),
    ).toEqual(['r01']);
  });

  it('RN-14: the prompt carries no name, email or secret', async () => {
    const paths = await workspace([groupRequest]);
    const model = fakeModel([{ kind: 'final', content: draft }]);

    await runCli({ argv: argv(paths), model: model.provider });

    const prompt = JSON.stringify(model.requests[0]?.messages);

    expect(prompt).not.toContain('@');
    expect(prompt).not.toContain('GEMINI');
  });

  it('RN-15: two runs over the same inputs produce the same plans', async () => {
    const paths = await workspace([request]);
    // A fixed clock: `seconds` is part of the record, so a real clock would
    // make two runs differ for a reason that has nothing to do with planning.
    const clock = () => 0;
    const first = fakeModel([{ kind: 'final', content: draft }]);

    await runCli({ argv: argv(paths), model: first.provider, now: clock });

    const firstPlans = await readFile(join(paths.out, 'plans.jsonl'), 'utf8');
    const second = fakeModel([{ kind: 'final', content: draft }]);

    await runCli({ argv: argv(paths), model: second.provider, now: clock });

    expect(await readFile(join(paths.out, 'plans.jsonl'), 'utf8')).toBe(
      firstPlans,
    );
  });

  it('RN-15b: the run summary records what the plan cost', async () => {
    const paths = await workspace([request]);
    const model = fakeModel([
      {
        kind: 'final',
        content: draft,
        usage: { promptTokens: 1000, completionTokens: 200 },
      },
    ]);

    await runCli({
      argv: argv(paths),
      // The real production model key, so the price table can price the call.
      model: { ...model.provider, id: 'gemini:gemini-3.5-flash-lite' },
    });

    const summary = JSON.parse(
      await readFile(join(paths.out, 'run-summary.json'), 'utf8'),
    ) as {
      model: string;
      usage: {
        requestId: string;
        promptTokens: number;
        completionTokens: number;
        costMicros: number;
        pricedCalls: number;
        unpricedCalls: number;
      }[];
    };

    expect(summary.usage).toHaveLength(1);
    expect(summary.usage[0]).toMatchObject({
      requestId: 'r01',
      promptTokens: 1000,
      completionTokens: 200,
      // 1000 input at $0.30/1M + 200 output at $2.50/1M.
      costMicros: 800,
      unpricedCalls: 0,
    });
  });

  it('RN-15c: a call without reported usage is unpriced, never zero cost', async () => {
    const paths = await workspace([request]);
    const model = fakeModel([{ kind: 'final', content: draft }]);

    await runCli({ argv: argv(paths), model: model.provider });

    const summary = JSON.parse(
      await readFile(join(paths.out, 'run-summary.json'), 'utf8'),
    ) as {
      usage: {
        costMicros: number;
        unpricedCalls: number;
        pricedCalls: number;
      }[];
    };

    expect(summary.usage[0]).toMatchObject({
      costMicros: 0,
      pricedCalls: 0,
      unpricedCalls: 1,
    });
  });

  it('RN-16: the same item chosen twice at one stop is costed twice, not rejected', async () => {
    const paths = await workspace([request]);
    const model = fakeModel([
      {
        kind: 'final',
        content: JSON.stringify({
          days: [
            {
              date: '2026-12-19',
              stops: [
                {
                  placeId: 'p001',
                  startAt: '2026-12-19T10:00:00+07:00',
                  endAt: '2026-12-19T11:00:00+07:00',
                  selectedItems: [
                    { itemId: 'p001-1', quantity: 1, memberIds: ['me'] },
                    { itemId: 'p001-1', quantity: 1, memberIds: ['me'] },
                  ],
                },
              ],
            },
          ],
        }),
      },
    ]);

    const code = await runCli({ argv: argv(paths), model: model.provider });

    expect(code).toBe(0);

    const [plan] = await readLines(join(paths.out, 'plans.jsonl'));

    expect(plan?.perPersonCost).toEqual({ me: 100000 });
  });

  it('RN-17: a plan naming an unknown member is never written', async () => {
    const paths = await workspace([request]);
    const model = fakeModel([
      {
        kind: 'final',
        content: JSON.stringify({
          days: [
            {
              date: '2026-12-19',
              stops: [
                {
                  placeId: 'p001',
                  startAt: '2026-12-19T10:00:00+07:00',
                  endAt: '2026-12-19T11:00:00+07:00',
                  selectedItems: [
                    { itemId: 'p001-1', quantity: 1, memberIds: ['m9'] },
                  ],
                },
              ],
            },
          ],
        }),
      },
    ]);

    await runCli({ argv: argv(paths), model: model.provider });

    expect(await readLines(join(paths.out, 'plans.jsonl'))).toEqual([]);
  });

  /**
   * PR#44: `pr-07`, `pr-08` and `pr-11` were logged as `(incomplete)` and their
   * drafts were still written to `plans.jsonl`. The loop marks a run
   * `incomplete` when it ends without a validated plan (repairs exhausted, a
   * provider error, a limit), so persisting that draft claims a success the
   * loop never reached. Only `completed` may become a plan.
   */
  it('RN-19: a draft from an incomplete run is not persisted as a plan', async () => {
    const paths = await workspace([request]);
    // A draft that is well formed and cheap to record, but fails a business
    // rule (p001 is open 08:00-22:00, so 06:00 is CLOSED). The repair round is
    // then answered by a provider error: the loop keeps the draft but reports
    // `incomplete`, and that draft must not become a plan.
    const closedDraft = JSON.stringify({
      days: [
        {
          date: '2026-12-19',
          stops: [
            {
              placeId: 'p001',
              startAt: '2026-12-19T06:00:00+07:00',
              endAt: '2026-12-19T07:00:00+07:00',
              selectedItems: [
                { itemId: 'p001-1', quantity: 1, memberIds: ['me'] },
              ],
            },
          ],
        },
      ],
    });
    const scripted = fakeModel([
      { kind: 'final', content: closedDraft },
      { kind: 'error', message: 'PROVIDER_DOWN' },
    ]);

    await runCli({ argv: argv(paths), model: scripted.provider });

    expect(await readLines(join(paths.out, 'plans.jsonl'))).toEqual([]);
    const summary = JSON.parse(
      await readFile(join(paths.out, 'run-summary.json'), 'utf8'),
    ) as { failed: { requestId: string; reason: string }[] };

    expect(summary.failed).toHaveLength(1);
    expect(summary.failed[0]?.requestId).toBe('r01');
    // The status and the loop's warnings stay in the reason: they are the
    // diagnostic, and dropping them would make the failure unreadable.
    expect(summary.failed[0]?.reason).toContain('incomplete');
    expect(summary.failed[0]?.reason).toContain('PROVIDER_DOWN');
  });

  it('RN-20: a completed run with a valid draft is still persisted', async () => {
    const paths = await workspace([request]);
    const model = fakeModel([{ kind: 'final', content: draft }]);

    const code = await runCli({ argv: argv(paths), model: model.provider });

    expect(code).toBe(0);
    expect(await readLines(join(paths.out, 'plans.jsonl'))).toHaveLength(1);
  });

  /**
   * RN-09 already covers a final answer that is not a schedule, and it asserts
   * more (the failed entry and the exit code). An earlier RN-21 repeated that
   * case under the name "a completed run whose draft cannot be parsed", which
   * is unreachable: `completed` requires a schema-valid draft
   * (`agent-loop.ts` returns `finish(null)` only when the schema is valid and
   * the validator reported nothing). It was removed rather than renamed,
   * because there is no reachable path left for it to test.
   *
   * This one covers the other exhaustion path: repairs run out, the loop ends
   * `incomplete` with the last draft still in the result, and the CLI must not
   * write it.
   */
  it('RN-22: an exhausted repair budget is not persisted as a plan', async () => {
    const paths = await workspace([request]);
    // Schema-valid but CLOSED (p001 is open 08:00-22:00). `AGENT_LIMITS`
    // allows 2 repairs and the counter starts at 0, so the third invalid
    // answer is the one that ends the run with REPAIR_ROUNDS.
    const closed = JSON.stringify({
      days: [
        {
          date: '2026-12-19',
          stops: [
            {
              placeId: 'p001',
              startAt: '2026-12-19T06:00:00+07:00',
              endAt: '2026-12-19T07:00:00+07:00',
              selectedItems: [
                { itemId: 'p001-1', quantity: 1, memberIds: ['me'] },
              ],
            },
          ],
        },
      ],
    });
    const model = fakeModel([
      { kind: 'final', content: closed },
      { kind: 'final', content: closed },
      { kind: 'final', content: closed },
    ]);

    await runCli({ argv: argv(paths), model: model.provider });

    // One call for the first answer and one per repair round.
    expect(model.requests).toHaveLength(3);
    expect(await readLines(join(paths.out, 'plans.jsonl'))).toEqual([]);

    const summary = JSON.parse(
      await readFile(join(paths.out, 'run-summary.json'), 'utf8'),
    ) as { failed: { requestId: string; reason: string }[] };

    expect(summary.failed).toHaveLength(1);
    expect(summary.failed[0]?.requestId).toBe('r01');
    // The status and the violations are the diagnostic, so both must survive.
    expect(summary.failed[0]?.reason).toContain('incomplete');
    expect(summary.failed[0]?.reason).toContain('REPAIR_ROUNDS');
    expect(summary.failed[0]?.reason).toContain('CLOSED');
  });

  it('RN-18: every model request of a CLI run carries the run signal', async () => {
    const paths = await workspace([request, groupRequest]);
    const model = fakeModel([
      { kind: 'final', content: draft },
      { kind: 'final', content: draft },
    ]);

    await runCli({ argv: argv(paths), model: model.provider });

    // At least one request per input request (a repair adds more).
    expect(model.requests.length).toBeGreaterThanOrEqual(2);
    expect(
      model.requests.every((entry) => entry.signal instanceof AbortSignal),
    ).toBe(true);
    // A finished request leaves nothing in flight.
    expect(model.requests.every((entry) => entry.signal?.aborted)).toBe(true);
  });
});
