import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  groupChoiceProblem,
  groupIdForPlanning,
  inviteLink,
  inviteTokenFrom,
  isInviteTokenShape,
  resolveActiveGroup,
} from "./group-selection.ts";

/**
 * The active-group rules, without a browser or a server.
 *
 * Plain ESM on the TypeScript source: Node 24 strips the types itself, and the
 * `.ts` import is explicit because Node resolves the real file name. Run with
 * `npm run test` in `apps/web`.
 */

const TOKEN = "a".repeat(43);

function group(id, overrides = {}) {
  return {
    id,
    name: `Group ${id}`,
    totalBudgetVnd: 1_000_000,
    ownerId: "owner-1",
    userId: "me",
    memberRole: "member",
    spendingCapVnd: null,
    activeMemberCount: 1,
    ...overrides,
  };
}

describe("resolveActiveGroup", () => {
  it("AS-01: no stored id is 'none', not a guess", () => {
    assert.deepEqual(resolveActiveGroup(null, [group("g1")]), {
      status: "none",
    });
    assert.deepEqual(resolveActiveGroup("  ", [group("g1")]), {
      status: "none",
    });
  });

  it("AS-02: a stored id that is still a group of the caller is selected", () => {
    const chosen = resolveActiveGroup("g2", [group("g1"), group("g2")]);

    assert.equal(chosen.status, "selected");
    assert.equal(chosen.status === "selected" && chosen.group.id, "g2");
  });

  it("AS-03: a stored id the caller no longer has is stale, and is not swapped for another group", () => {
    const chosen = resolveActiveGroup("gone", [group("g1")]);

    assert.deepEqual(chosen, { status: "stale", groupId: "gone" });
    assert.equal(groupIdForPlanning(chosen), null);
    assert.match(groupChoiceProblem(chosen) ?? "", /chọn lại/i);
  });

  it("AS-04: a stored id is stale when the caller has no groups at all", () => {
    assert.equal(resolveActiveGroup("g1", []).status, "stale");
  });

  it("AS-05: only a selected group yields a group id for planning", () => {
    assert.equal(groupIdForPlanning({ status: "none" }), null);
    assert.equal(
      groupIdForPlanning({ status: "selected", group: group("g1") }),
      "g1",
    );
  });

  it("AS-06: a selected group has no problem message", () => {
    assert.equal(
      groupChoiceProblem({ status: "selected", group: group("g1") }),
      null,
    );
  });
});

describe("invite tokens", () => {
  it("AS-07: a token is 43 URL-safe characters", () => {
    assert.equal(isInviteTokenShape(TOKEN), true);
    assert.equal(isInviteTokenShape("short"), false);
    assert.equal(isInviteTokenShape(`${"a".repeat(42)}!`), false);
  });

  it("AS-08: a pasted link is reduced to its token", () => {
    assert.equal(
      inviteTokenFrom(`https://app.example/groups/join?token=${TOKEN}`),
      TOKEN,
    );
    assert.equal(inviteTokenFrom(`  ${TOKEN}  `), TOKEN);
  });

  it("AS-09: a value without a token shape becomes empty, never a guess", () => {
    assert.equal(inviteTokenFrom("https://app.example/groups/join"), "");
    assert.equal(inviteTokenFrom("not-a-token"), "");
  });

  it("AS-10: the app's own link is built only from a valid token", () => {
    assert.equal(
      inviteLink("https://app.example/", TOKEN),
      `https://app.example/groups/join?token=${TOKEN}`,
    );
    assert.equal(inviteLink("https://app.example", "nope"), null);
  });
});
