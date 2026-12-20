import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { INTERESTS, MAX_INTERESTS, validateInterests } from "./profile-form.ts";

/** The shared checks of the interest form. Run with `npm run test` in `apps/web`. */

describe("INTERESTS", () => {
  it("PF-01: the vocabulary is the API's: 17 distinct values", () => {
    const values = INTERESTS.map((entry) => entry.value);

    assert.equal(values.length, 17);
    assert.equal(new Set(values).size, 17);
    assert.equal(new Set(INTERESTS.map((entry) => entry.label)).size, 17);
  });
});

describe("validateInterests", () => {
  it("PF-02: an empty selection is valid: it clears the profile", () => {
    assert.equal(validateInterests([]), null);
  });

  it("PF-03: known values up to the cap are accepted", () => {
    const values = INTERESTS.slice(0, MAX_INTERESTS).map(
      (entry) => entry.value,
    );

    assert.equal(validateInterests(values), null);
  });

  it("PF-04: more than the cap is refused", () => {
    const tooMany = Array.from(
      { length: MAX_INTERESTS + 1 },
      (_unused, index) => INTERESTS[index].value,
    );

    assert.equal(tooMany.length, MAX_INTERESTS + 1);
    // The vocabulary is longer than the cap, so this is a real case.
    assert.ok(INTERESTS.length > MAX_INTERESTS);
    assert.match(validateInterests(tooMany) ?? "", /tối đa/);
  });

  it("PF-05: a duplicate is refused, even within the cap", () => {
    assert.match(validateInterests(["cafe", "cafe"]) ?? "", /hai lần/);
  });

  it("PF-06: a value outside the vocabulary is refused and named", () => {
    assert.match(validateInterests(["cafe", "nope"]) ?? "", /nope/);
    // Case and spacing matter: the API compares exact strings.
    assert.ok(validateInterests(["Cafe"]) !== null);
    assert.ok(validateInterests([" cafe"]) !== null);
  });
});
