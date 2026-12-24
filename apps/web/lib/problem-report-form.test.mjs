import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MAX_DETAIL_LENGTH,
  PROBLEM_CATEGORIES,
  problemCategoryLabel,
  validateProblemReport,
} from "./problem-report-form.ts";

/** The shared checks of the problem report form. Run with `npm run test` in `apps/web`. */

describe("PROBLEM_CATEGORIES", () => {
  it("PRF-01: the vocabulary is the brief's four kinds, all distinct", () => {
    const values = PROBLEM_CATEGORIES.map((entry) => entry.value);

    assert.deepEqual(values, [
      "closed",
      "wrong-price",
      "too-far",
      "not-a-good-fit",
    ]);
    assert.equal(new Set(values).size, 4);
    assert.equal(
      new Set(PROBLEM_CATEGORIES.map((entry) => entry.label)).size,
      4,
    );
  });

  it("PRF-02: a label is Vietnamese for a known value and the raw value otherwise", () => {
    assert.equal(problemCategoryLabel("closed"), "Đã đóng cửa");
    assert.equal(problemCategoryLabel("haunted"), "haunted");
  });
});

describe("validateProblemReport", () => {
  it("PRF-03: a missing category is refused", () => {
    assert.match(validateProblemReport("", "x") ?? "", /Chọn một loại/);
  });

  it("PRF-04: an unknown category is refused", () => {
    assert.match(
      validateProblemReport("haunted", "x") ?? "",
      /không hợp lệ/,
    );
  });

  it("PRF-05: a blank detail is refused", () => {
    assert.match(
      validateProblemReport("closed", "   ") ?? "",
      /Mô tả ngắn gọn/,
    );
  });

  it("PRF-06: a detail over the cap is refused", () => {
    assert.match(
      validateProblemReport("closed", "x".repeat(MAX_DETAIL_LENGTH + 1)) ?? "",
      /tối đa/,
    );
  });

  it("PRF-07: a known category and a real detail are accepted", () => {
    for (const option of PROBLEM_CATEGORIES) {
      assert.equal(validateProblemReport(option.value, "Có vấn đề."), null);
    }
  });

  it("PRF-08: the cap itself is allowed, one over is not", () => {
    assert.equal(
      validateProblemReport("closed", "x".repeat(MAX_DETAIL_LENGTH)),
      null,
    );
    assert.notEqual(
      validateProblemReport("closed", "x".repeat(MAX_DETAIL_LENGTH + 1)),
      null,
    );
  });
});
