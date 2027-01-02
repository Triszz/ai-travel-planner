import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import ts from "typescript";

/** F5: the browser side of collect, Confirmation 1 and schedule generation. */

const nodeRequire = createRequire(import.meta.url);

function loadModule(file, fakeFetch) {
  const source = fs.readFileSync(
    new URL(`../${file}`, import.meta.url),
    "utf8",
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: file,
  });
  const mod = { exports: {} };
  const requireFrom = (specifier) =>
    specifier.startsWith("./")
      ? loadModule(`lib/${specifier.slice(2)}.ts`, fakeFetch)
      : nodeRequire(specifier);

  new Function("require", "module", "exports", "fetch", outputText)(
    requireFrom,
    mod,
    mod.exports,
    fakeFetch,
  );

  return mod.exports;
}

const shortlist = loadModule("lib/shortlist.ts");
const { initialPlanFormState, validatePlanForm } =
  loadModule("lib/plan-form.ts");
const { messageForProblem } = loadModule("lib/problems.ts");

const RUN_ID = "3F2504E0-4F89-41D3-9A0C-0305E82C3301";
const ETAG = '"shortlist-11111111-2222-3333-4444-555555555555"';
const KEY_PATTERN = /^[\x20-\x7e]{1,128}$/;

/** Runs one client call against a fake API and returns the requests it made. */
async function record(call, answer = { status: 200, body: {} }) {
  const calls = [];
  const api = loadModule("lib/api.ts", async (url, init) => {
    calls.push({ url, init });

    if (answer instanceof Error) {
      throw answer;
    }

    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: answer.headers,
    });
  });
  let error = null;

  try {
    await call(api);
  } catch (caught) {
    error = caught;
  }

  return { calls, error, api };
}

const TRIP = {
  prompt: "A museum day",
  date: "2027-01-10",
  hoursFrom: "09:00",
  hoursTo: "17:00",
  startingPoint: "p001",
};

describe("F5 shortlist rules", () => {
  it("SL-01: confirmation is offered for exactly 8 to 12 places", () => {
    assert.match(shortlist.confirmBlocker(7), /thêm 1 địa điểm/);
    assert.equal(shortlist.confirmBlocker(8), null);
    assert.equal(shortlist.confirmBlocker(12), null);
    assert.match(shortlist.confirmBlocker(13), /bớt 1 địa điểm/);
  });

  it("SL-02: keys are valid, stable per intent and distinct across intents", () => {
    const key = shortlist.confirmationKey(ETAG);

    assert.match(key, KEY_PATTERN);
    assert.equal(key, shortlist.confirmationKey(ETAG));
    assert.notEqual(key, shortlist.confirmationKey(ETAG.replace("1", "9")));
    assert.match(shortlist.scheduleKey(RUN_ID), KEY_PATTERN);
    assert.equal(
      shortlist.scheduleKey(RUN_ID),
      shortlist.scheduleKey(RUN_ID.toLowerCase()),
    );
  });

  it("SL-03: aliases map to names in the backend's order", () => {
    const member = (userId, status = "active") => ({
      userId,
      status,
      displayName: `name-${userId}`,
    });
    const names = shortlist.participantNames("b", [
      member("d"),
      member("b"),
      member("a"),
      member("c", "left"),
    ]);

    assert.deepEqual(
      [...names],
      [
        ["me", "Bạn"],
        ["m1", "name-a"],
        ["m2", "name-d"],
      ],
    );
  });

  it("SL-04: an unknown participant gets a neutral label, never a guess", () => {
    const names = shortlist.participantNames(null, [
      { userId: "a", displayName: "An", status: "active" },
    ]);
    const opinions = shortlist.opinionsOf(
      { scores: { m10: 1, m2: 5, me: 8 }, reasoning: { me: "Gần." } },
      names,
    );

    assert.deepEqual(
      opinions.map((entry) => [entry.name, entry.score, entry.reason]),
      [
        ["Bạn", 8, "Gần."],
        ["Thành viên m2", 5, ""],
        ["Thành viên m10", 1, ""],
      ],
    );
  });
});

describe("F5 planning form", () => {
  const errorsFor = (values) =>
    validatePlanForm(
      initialPlanFormState({ ...TRIP, ...values }).values,
      "2027-01-02",
    );

  it("SL-05: an individual trip needs its own whole, non-negative budget", () => {
    for (const amountVnd of ["", "-1", "1.5", "abc"]) {
      assert.ok(errorsFor({ amountVnd }).amountVnd, amountVnd);
    }

    assert.deepEqual(errorsFor({ amountVnd: "0" }), {});
    assert.deepEqual(errorsFor({ amountVnd: "500000" }), {});
  });

  it("SL-06: a group trip needs no amount", () => {
    assert.deepEqual(errorsFor({ groupId: RUN_ID }), {});
    assert.ok(errorsFor({ groupId: "not-a-uuid" }).groupId);
  });
});

describe("F5 API client", () => {
  it("SL-07: create sends one request, without an Idempotency-Key", async () => {
    const { calls } = await record((api) =>
      api.createShortlist("t", { ...TRIP, amountVnd: 500000 }),
    );

    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/api\/v1\/planning-runs\/shortlists$/);
    assert.equal(calls[0].init.headers["Idempotency-Key"], undefined);
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      ...TRIP,
      amountVnd: 500000,
    });
  });

  it("SL-08: a dropped connection is never resent", async () => {
    const { calls, error } = await record(
      (api) => api.createShortlist("t", { ...TRIP, groupId: RUN_ID }),
      new TypeError("fetch failed"),
    );

    assert.equal(calls.length, 1);
    assert.equal(error.name, "NetworkError");
  });

  it("SL-09: an edit carries If-Match and only candidate operations", async () => {
    const operations = [{ candidateId: "c1", action: "remove" }];
    const { calls } = await record((api) =>
      api.updateShortlist("t", RUN_ID, ETAG, operations),
    );

    assert.equal(calls[0].init.method, "PATCH");
    assert.equal(calls[0].init.headers["If-Match"], ETAG);
    assert.deepEqual(JSON.parse(calls[0].init.body), { operations });
  });

  it("SL-10: confirm sends the ETag and key with an empty object", async () => {
    const { calls } = await record((api) =>
      api.confirmShortlist("t", RUN_ID, ETAG, "k1"),
    );

    assert.match(calls[0].url, /\/shortlist\/confirm$/);
    assert.equal(calls[0].init.headers["If-Match"], ETAG);
    assert.equal(calls[0].init.headers["Idempotency-Key"], "k1");
    assert.equal(calls[0].init.body, "{}");
  });

  it("SL-11: a failed schedule surfaces its code for a same-key retry", async () => {
    const { calls, error } = await record(
      (api) => api.generateSchedule("t", RUN_ID, "k2"),
      { status: 409, body: { code: "SCHEDULE_GENERATION_FAILED" } },
    );

    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.headers["Idempotency-Key"], "k2");
    assert.equal(error.code, "SCHEDULE_GENERATION_FAILED");
  });

  it("SL-12: every shortlist problem has its own Vietnamese message", () => {
    const fallback = messageForProblem({ status: 409, code: "SOMETHING" });

    for (const code of [
      "SHORTLIST_NOT_FOUND",
      "SHORTLIST_INVALID",
      "SHORTLIST_COLLECTION_FAILED",
      "SHORTLIST_VERSION_CONFLICT",
      "SHORTLIST_STATE_CONFLICT",
      "SHORTLIST_ALREADY_CONFIRMED",
      "SHORTLIST_NOT_CONFIRMED",
      "INVALID_SHORTLIST_OPERATION",
      "SCHEDULE_NOT_GENERATED",
      "SCHEDULE_ALREADY_GENERATED",
      "SCHEDULE_GENERATION_FAILED",
      "DURABLE_LEDGER_UNAVAILABLE",
    ]) {
      assert.notEqual(messageForProblem({ status: 409, code }), fallback, code);
    }
  });
});
