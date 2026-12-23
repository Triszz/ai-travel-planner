import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  alertTone,
  average,
  count,
  duration,
  instantUtc,
  NO_SAMPLE,
  percent,
  rate,
  sloTone,
  structureTone,
  unavailable,
  usd,
} from "./observability-format.ts";

/**
 * The display rules of the observability dashboard.
 *
 * The one that matters: an unavailable value must never read as zero.
 */

describe("unavailable is never zero", () => {
  it("OF-01: a null percentage is the no-sample marker, not 0%", () => {
    assert.equal(percent(null), NO_SAMPLE);
    assert.equal(percent(undefined), NO_SAMPLE);
    assert.notEqual(percent(null), "0.0%");
  });

  it("OF-02: a real zero is shown as zero", () => {
    assert.equal(percent(0), "0.0%");
    assert.equal(count(0), "0");
  });

  it("OF-03: a null rate is not 0%", () => {
    assert.equal(rate(null), NO_SAMPLE);
    assert.equal(rate(0), "0.0%");
    assert.equal(rate(0.256), "25.6%");
  });

  it("OF-04: a null duration is not 0 ms", () => {
    assert.equal(duration(null), NO_SAMPLE);
    assert.equal(duration(0), "0 ms");
    assert.equal(duration(1500), "1.50 s");
  });

  it("OF-05: a null average is not 0.00", () => {
    assert.equal(average(null), NO_SAMPLE);
    assert.equal(average(0), "0.00");
  });

  it("OF-06: an unavailable metric carries its reason", () => {
    assert.match(unavailable("no pricing table"), /^không có sẵn: /);
    assert.match(unavailable("no pricing table"), /no pricing table/);
  });

  it("OF-07: micro-USD becomes dollars, and null is never $0", () => {
    assert.equal(usd(null), NO_SAMPLE);
    assert.notEqual(usd(null), "$0");
    // Zero spend is a real answer, and it is shown as one.
    assert.equal(usd(0), "$0");
    assert.equal(usd(800), "$0.0008");
    assert.equal(usd(300_000), "$0.3");
    assert.equal(usd(5_000_000), "$5");
    assert.equal(usd(1_234_567), "$1.234567");
  });
});

describe("instants", () => {
  it("OF-07: an instant is shown in UTC, labelled", () => {
    assert.equal(
      instantUtc("2026-12-19T18:20:00.481Z"),
      "2026-12-19 18:20:00 UTC",
    );
  });

  it("OF-08: a missing or broken instant is not a guess", () => {
    assert.equal(instantUtc(null), NO_SAMPLE);
    assert.equal(instantUtc("yesterday"), "không đọc được thời gian");
  });
});

describe("tones", () => {
  it("OF-09: an unknown verdict is never green", () => {
    assert.equal(structureTone("valid"), "success");
    assert.equal(structureTone("invalid"), "danger");
    assert.equal(structureTone("not_checked"), "warning");
    assert.equal(structureTone(undefined), "neutral");
  });

  it("OF-10: an unknown SLO state is not healthy", () => {
    assert.equal(sloTone("HEALTHY"), "success");
    assert.equal(sloTone("BREACHED"), "danger");
    assert.equal(sloTone("INSUFFICIENT_DATA"), "warning");
    assert.equal(sloTone(null), "neutral");
  });

  it("OF-11: a firing alert is not green", () => {
    assert.equal(alertTone("firing"), "danger");
    assert.equal(alertTone("resolved"), "success");
    assert.equal(alertTone(undefined), "neutral");
  });
});
