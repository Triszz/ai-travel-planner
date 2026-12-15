import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { validateCap, validateGroupForm } from "./group-form.ts";

/** The shared checks of the group forms. Run with `npm run test` in `apps/web`. */

describe("validateGroupForm", () => {
  it("GF-01: a name and a positive whole amount are accepted", () => {
    assert.deepEqual(
      validateGroupForm({ name: "Saigon weekend", totalBudgetVnd: "4000000" }),
      {},
    );
  });

  it("GF-02: the name is required and at most 80 characters", () => {
    assert.ok(validateGroupForm({ name: "  ", totalBudgetVnd: "1" }).name);
    assert.ok(
      validateGroupForm({ name: "a".repeat(81), totalBudgetVnd: "1" }).name,
    );
  });

  it("GF-03: the total must be a whole amount within the API limit", () => {
    for (const value of ["", "0", "-5", "10.5", "1e6", "abc"]) {
      assert.ok(
        validateGroupForm({ name: "Trip", totalBudgetVnd: value })
          .totalBudgetVnd,
        value,
      );
    }

    assert.ok(
      validateGroupForm({ name: "Trip", totalBudgetVnd: "1000000001" })
        .totalBudgetVnd,
    );
    assert.equal(
      validateGroupForm({ name: "Trip", totalBudgetVnd: "1000000000" })
        .totalBudgetVnd,
      undefined,
    );
  });
});

describe("validateCap", () => {
  it("GF-04: an empty cap is valid: it clears the cap", () => {
    assert.equal(validateCap(""), null);
    assert.equal(validateCap("   "), null);
  });

  it("GF-05: zero is a real cap, not 'no cap'", () => {
    assert.equal(validateCap("0"), null);
  });

  it("GF-06: a negative, decimal or over-limit cap is rejected", () => {
    for (const value of ["-1", "1.5", "1000000001", "abc"]) {
      assert.notEqual(validateCap(value), null, value);
    }
  });
});
