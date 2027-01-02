import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import ts from "typescript";

/**
 * PA#6 F4: when a limit stops the agent, the best draft stays available and
 * the limit is shown as an unmistakable RED warning, distinct from ordinary
 * amber warnings. No backend contract or limit configuration is asserted here.
 */

const RED_ALERT_CLASSES = "border-danger/40 bg-danger/8 text-danger";
const AMBER_ALERT_CLASSES = "border-warning/40 bg-warning/8 text-warning";

const LIMIT_REASONS = [
  ["TIMEOUT", "Agent đã hết thời gian 90 giây."],
  ["TOOL_CALLS", "Agent đã dùng hết 12 lượt gọi công cụ."],
  ["REPAIR_ROUNDS", "Agent đã dùng hết 2 vòng sửa lỗi."],
  ["SPEND_CAP", "Agent đã đạt tới giới hạn chi phí của lần chạy."],
];

function readSource(file) {
  return new TextDecoder("utf-8", { fatal: true }).decode(
    fs.readFileSync(new URL(`../${file}`, import.meta.url)),
  );
}

const nodeRequire = createRequire(import.meta.url);

/** Load a TS/TSX module through the installed TypeScript transpiler. */
function loadModule(file) {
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
  new Function("require", "module", "exports", outputText)(
    requireFrom,
    mod,
    mod.exports,
  );
  return mod.exports;
}

const { Alert } = loadModule("components/ui/alert.tsx");
const { initialPlanFormState, limitAlertView, limitSummary } =
  loadModule("lib/plan-form.ts");

const draft = (placeId) => ({
  days: [
    {
      date: "2026-12-29",
      stops: [
        {
          placeId,
          startAt: "2026-12-29T09:00:00+07:00",
          endAt: "2026-12-29T10:00:00+07:00",
          selectedItems: [],
        },
      ],
    },
  ],
});

function stateWith(overrides = {}) {
  return {
    ...initialPlanFormState(),
    phase: "incomplete",
    awaitingConfirmation: true,
    draft: draft("p001"),
    ...overrides,
  };
}

describe("planning form: limit-reached red warning (PA#6 F4)", () => {
  for (const [reason, summary] of LIMIT_REASONS) {
    it(`LF-01/${reason}: a limit stop gets a red alert and keeps the best draft`, () => {
      const state = stateWith({
        limitReached: reason,
        warnings: ["Still not valid after 2 repair rounds."],
      });
      const banner = limitAlertView(state);

      assert.ok(banner !== null);
      assert.equal(banner.reason, summary);
      assert.match(banner.title, /giới hạn/);
      assert.deepEqual(banner.warnings, state.warnings);
      // The reason and limit condition are text, not colour alone.
      assert.equal(limitSummary(reason), summary);
      assert.ok(state.draft !== null && state.awaitingConfirmation);

      const element = Alert({
        tone: banner.reason !== null ? "error" : "warning",
        title: banner.title,
      });
      assert.ok(element.props.className.includes(RED_ALERT_CLASSES));
      assert.ok(!element.props.className.includes(AMBER_ALERT_CLASSES));
      assert.equal(element.props.role, "alert");
    });
  }

  it("LF-02: ordinary agent warnings stay amber, with the original title", () => {
    const state = stateWith({
      limitReached: null,
      warnings: ["The model provider failed."],
    });
    const banner = limitAlertView(state);

    assert.ok(banner !== null);
    assert.equal(banner.reason, null);
    assert.equal(banner.title, "Agent chưa hoàn tất lịch trình");
    assert.equal(
      Alert({ tone: "warning" }).props.className.includes(AMBER_ALERT_CLASSES),
      true,
    );
  });

  it("LF-03: successful planning and null limitReached show no limit warning", () => {
    for (const state of [
      initialPlanFormState(),
      stateWith({
        limitReached: null,
        warnings: [],
        error: null,
        phase: "idle",
      }),
    ]) {
      assert.equal(limitAlertView(state), null);
      assert.equal(limitSummary(state.limitReached), null);
    }
  });

  it("LF-04: an unknown limit value does not invent a reason or turn red", () => {
    const state = stateWith({ limitReached: "SOMETHING_ELSE", warnings: [] });

    assert.equal(limitSummary(state.limitReached), null);
    assert.equal(limitAlertView(state), null);
  });

  it("LF-05: the planning form renders red for limit stops and keeps the draft flow", () => {
    const form = readSource("components/travel/planning-form.tsx");
    const alert = readSource("components/ui/alert.tsx");

    assert.ok(alert.includes(`error: "${RED_ALERT_CLASSES}"`));
    assert.ok(alert.includes(`warning: "${AMBER_ALERT_CLASSES}"`));
    assert.ok(alert.includes('role={tone === "success" ? "status" : "alert"}'));
    assert.ok(
      form.includes('tone={banner.reason !== null ? "error" : "warning"}'),
    );
    assert.ok(
      form.includes("<Confirmation state={state} pending={pending} />"),
    );
    assert.ok(
      form.includes("state.awaitingConfirmation && state.draft !== null"),
    );
    // Ordinary error handling is untouched.
    assert.ok(
      form.includes('tone={state.phase === "timed-out" ? "warning" : "error"}'),
    );
  });
});
