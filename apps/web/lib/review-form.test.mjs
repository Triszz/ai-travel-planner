import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MAX_RATING,
  MIN_RATING,
  parseRating,
  RATINGS,
  ratingLabel,
  ratingStars,
  validateRating,
} from "./review-form.ts";

/** The star rating of a review. Run with `npm run test` in `apps/web`. */

describe("RATINGS", () => {
  it("RF-01: the choices are the five whole stars, high to low", () => {
    assert.deepEqual(RATINGS, [5, 4, 3, 2, 1]);
    assert.equal(MIN_RATING, 1);
    assert.equal(MAX_RATING, 5);
  });
});

describe("parseRating", () => {
  it("RF-02: a whole star from 1 to 5 is accepted", () => {
    for (const value of [1, 2, 3, 4, 5]) {
      assert.equal(parseRating(value), value);
      assert.equal(parseRating(String(value)), value);
    }
  });

  it("RF-03: 0 and 6 are refused", () => {
    assert.equal(parseRating(0), null);
    assert.equal(parseRating(6), null);
    assert.equal(parseRating("0"), null);
    assert.equal(parseRating("6"), null);
  });

  it("RF-04: decimals, strings that are not numbers and empty values are refused", () => {
    for (const bad of [
      4.5,
      "4.5",
      "abc",
      "",
      "   ",
      null,
      undefined,
      true,
      {},
      [],
    ]) {
      assert.equal(parseRating(bad), null, `${String(bad)} must be refused`);
    }
  });

  it("RF-05: a blank string is not a rating of zero", () => {
    // Number("") is 0, which would sneak past a naive range check.
    assert.equal(parseRating(""), null);
  });
});

describe("validateRating", () => {
  it("RF-06: a valid rating has no message, an invalid one names the range", () => {
    assert.equal(validateRating(3), null);
    assert.match(validateRating(9) ?? "", /1 đến 5/);
    assert.match(validateRating("") ?? "", /1 đến 5/);
  });
});

describe("rating display", () => {
  it("RF-07: a label and its stars", () => {
    assert.equal(ratingLabel(4), "4/5 sao");
    assert.equal(ratingStars(4), "★★★★☆");
    assert.equal(ratingStars(5), "★★★★★");
    assert.equal(ratingStars(1), "★☆☆☆☆");
  });

  it("RF-08: an out-of-range value cannot draw more than five stars", () => {
    assert.equal(ratingStars(9), "★★★★★");
    assert.equal(ratingStars(-2), "☆☆☆☆☆");
  });
});
