import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  candidatesEmptyMessage,
  optInLabel,
  scoreBand,
  REPORT_CATEGORY_LABELS,
} from "./companions.ts";

describe("Travel Companions web helpers", () => {
  it("bands a score without changing it", () => {
    assert.equal(scoreBand(100), "high");
    assert.equal(scoreBand(60), "high");
    assert.equal(scoreBand(59), "medium");
    assert.equal(scoreBand(30), "medium");
    assert.equal(scoreBand(29), "low");
    assert.equal(scoreBand(0), "low");
  });

  it("states the stored opt-in state in words", () => {
    assert.equal(optInLabel(true), "Đang tham gia");
    assert.equal(optInLabel(false), "Chưa tham gia");
  });

  it("explains an empty list by its actual cause", () => {
    assert.match(candidatesEmptyMessage(false), /tham gia/);
    assert.notEqual(
      candidatesEmptyMessage(false),
      candidatesEmptyMessage(true),
    );
  });

  it("labels every report category", () => {
    for (const label of Object.values(REPORT_CATEGORY_LABELS)) {
      assert.equal(typeof label, "string");
      assert.notEqual(label, "");
    }
    assert.equal(Object.keys(REPORT_CATEGORY_LABELS).length, 5);
  });
});
