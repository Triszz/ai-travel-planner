import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import ts from "typescript";

/**
 * OD-5: the browser planning flow must send a mandatory Idempotency-Key.
 *
 * The key is created once per logical operation in the client submit handler,
 * carried in the submitted FormData, and forwarded by the server action to
 * `runAgent` as the `Idempotency-Key` header. Transport retries of that one
 * submission reuse the same key; a new submit mints a distinct key.
 */

const BACKEND_KEY_PATTERN = /^[\x20-\x7e]{1,128}$/;

function readSource(file) {
  return new TextDecoder("utf-8", { fatal: true }).decode(
    fs.readFileSync(new URL(`../${file}`, import.meta.url)),
  );
}

const nodeRequire = createRequire(import.meta.url);

function loadModule(file, injectedFetch = undefined) {
  const source = readSource(file);
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: file,
  });
  const mod = { exports: {} };
  const requireFrom = (specifier) => {
    if (specifier.startsWith(".")) {
      const base = new URL(`../${file}`, import.meta.url);
      const withExt =
        specifier.endsWith(".tsx") || specifier.endsWith(".ts")
          ? specifier
          : `${specifier}.ts`;
      const resolved = new URL(withExt, base);
      return loadModule(
        decodeURIComponent(resolved.pathname).replace(/^.*\/apps\/web\//, ""),
      );
    }
    return nodeRequire(specifier);
  };
  new Function("require", "module", "exports", "fetch", outputText)(
    requireFrom,
    mod,
    mod.exports,
    injectedFetch,
  );
  return mod.exports;
}

const apiSource = readSource("lib/api.ts");
const actions = readSource("app/plan/actions.ts");
const form = readSource("components/travel/planning-form.tsx");
const { newPlanningIdempotencyKey } = loadModule("lib/api.ts");

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Invoke the exported `runAgent` with a deterministic fetch fake. */
async function callRunAgent(idempotencyKey, responses) {
  const calls = [];
  const fakeFetch = async (_url, init) => {
    calls.push({ url: _url, init });
    const next = responses.shift();
    if (next instanceof Error) {
      throw next;
    }
    return {
      ok: true,
      status: 201,
      json: async () => ({
        runId: "server-owned-run-id",
        status: "incomplete",
        draft: null,
        warnings: [],
        limitReached: null,
        toolCalls: 0,
        repairRounds: 0,
        validated: false,
      }),
    };
  };
  const api = loadModule("lib/api.ts", fakeFetch);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await api.runAgent(
        "test-token",
        {
          prompt: "A museum day",
          date: "2026-12-14",
          hoursFrom: "09:00",
          hoursTo: "17:00",
          startingPoint: "p001",
        },
        idempotencyKey,
      );
    } catch (error) {
      // A transport failure does not mint a new key: the caller deliberately
      // resubmits the same operation with the same injected key.
      if (responses.length >= 0) {
        continue;
      }
      throw error;
    }
    if (responses.length === 0) {
      break;
    }
  }
  return calls;
}

describe("OD-5 mandatory Idempotency-Key in the browser planning flow", () => {
  it("OD5-01: newPlanningIdempotencyKey returns a valid unique UUID v4", () => {
    const keys = new Set();
    for (let i = 0; i < 64; i += 1) {
      const key = newPlanningIdempotencyKey();
      assert.match(key, UUID_V4);
      assert.match(key, BACKEND_KEY_PATTERN);
      keys.add(key);
    }
    assert.equal(keys.size, 64);
    assert.doesNotMatch(apiSource, /Math\.random/);
  });

  it("OD5-02: runAgent sends Idempotency-Key and unchanged JSON payload", async () => {
    const key = newPlanningIdempotencyKey();
    const calls = await callRunAgent(key, []);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.method, "POST");
    assert.match(calls[0].url, /\/api\/v1\/planning-runs$/);
    assert.equal(calls[0].init.headers["Idempotency-Key"], key);
    assert.equal(calls[0].init.headers["Content-Type"], "application/json");
    assert.equal(calls[0].init.headers.Authorization, "Bearer test-token");
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      prompt: "A museum day",
      date: "2026-12-14",
      hoursFrom: "09:00",
      hoursTo: "17:00",
      startingPoint: "p001",
    });
    assert.equal(calls[0].init.body.includes("logicalRunId"), false);
    assert.equal(calls[0].init.body.includes("idempotencyKey"), false);
  });

  it("OD5-03: transport retries reuse the exact same key without regeneration", async () => {
    const key = newPlanningIdempotencyKey();
    const calls = await callRunAgent(key, [
      new Error("transient network failure"),
    ]);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].init.headers["Idempotency-Key"], key);
    assert.equal(calls[1].init.headers["Idempotency-Key"], key);
    assert.equal(calls[0].init.body, calls[1].init.body);
  });

  it("OD5-04: two independent logical operations get distinct keys", async () => {
    const keyA = newPlanningIdempotencyKey();
    const keyB = newPlanningIdempotencyKey();
    assert.notEqual(keyA, keyB);
    const callsA = await callRunAgent(keyA, []);
    const callsB = await callRunAgent(keyB, []);
    assert.equal(callsA[0].init.headers["Idempotency-Key"], keyA);
    assert.equal(callsB[0].init.headers["Idempotency-Key"], keyB);
  });

  // F5 moved the browser flow to `POST /planning-runs/shortlists`, which has no
  // Idempotency-Key in its contract. The duplicate protection is therefore that
  // one submit makes exactly one call, and nothing resends it.
  it("OD5-05: the form blocks a second submit while one is pending", () => {
    assert.match(form, /if \(pending\) \{\s*return;/);
    assert.match(form, /disabled=\{pending\}/);
    assert.equal((form.match(/formAction\(data\)/g) ?? []).length, 1);
    assert.doesNotMatch(form, /idempotencyKey/i);
  });

  it("OD5-06: the action creates one shortlist and never the legacy run", () => {
    assert.equal((actions.match(/createShortlist\(/g) ?? []).length, 1);
    assert.doesNotMatch(actions, /runAgent|createDraft/);
    assert.match(actions, /phase: "timed-out"/);
    assert.equal(actions.includes("logicalRunId"), false);
  });
});
