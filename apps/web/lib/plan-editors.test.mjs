import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  eligibleEditors,
  isEligibleEditor,
} from "./plan-editors.ts";

const OWNER = "owner-user";

describe("M5-B web sharing eligibility", () => {
  it("offers only distinct active members other than the owner", () => {
    const members = [
      { userId: OWNER, displayName: "Owner", status: "active" },
      { userId: "b", displayName: "B", status: "active" },
      { userId: "c", displayName: "C", status: "inactive" },
      { userId: "d", displayName: "D", status: "active" },
      { userId: "d", displayName: "D duplicate", status: "active" },
      { userId: "", displayName: "Empty", status: "active" },
    ];

    assert.deepEqual(
      eligibleEditors(members, OWNER).map((member) => member.userId),
      ["b", "d"],
    );
    assert.equal(isEligibleEditor(members, OWNER, "b"), true);
    assert.equal(isEligibleEditor(members, OWNER, OWNER), false);
    assert.equal(isEligibleEditor(members, OWNER, "c"), false);
    assert.equal(isEligibleEditor(members, OWNER, "stranger"), false);
  });

  it("offers nobody when there is no active member besides the owner", () => {
    assert.deepEqual(
      eligibleEditors(
        [{ userId: OWNER, displayName: "Owner", status: "active" }],
        OWNER,
      ),
      [],
    );
  });
});
