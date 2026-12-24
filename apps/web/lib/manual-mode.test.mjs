import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  addMinutes,
  clockOfIso,
  isClock,
  manualDaysFromSchedule,
  manualProblems,
  membersForGroup,
  moveStopTo,
  pruneStalePayers,
  scheduleFromManualDays,
  scheduleTotal,
  stopProblem,
  stopTotal,
  unknownPayerProblems,
} from "./manual-mode.ts";

/**
 * Manual Mode's pure helpers.
 *
 * The point of these tests is the boundary: the client checks structure only,
 * and the schedule it builds is exactly what the backend's `parseSchedule`
 * accepts. No business rule (opening hours, travel time, rain, budget) is
 * decided here, and the tests assert that too.
 */

const stop = (overrides = {}) => ({
  key: "k1",
  placeId: "p001",
  placeName: "Bảo tàng",
  start: "09:00",
  end: "10:30",
  items: [{ itemId: "i1", quantity: 1, memberIds: ["m1"] }],
  ...overrides,
});

describe("manual mode: clock helpers", () => {
  it("MM-01: isClock accepts only a real HH:MM", () => {
    assert.equal(isClock("09:30"), true);
    assert.equal(isClock("00:00"), true);
    assert.equal(isClock("23:59"), true);
    assert.equal(isClock("24:00"), false);
    assert.equal(isClock("9:30"), false);
    assert.equal(isClock(""), false);
  });

  it("MM-02: addMinutes stays inside the same day", () => {
    assert.equal(addMinutes("09:00", 90), "10:30");
    assert.equal(addMinutes("23:30", 120), "23:59");
  });
});

describe("manual mode: one stop", () => {
  it("MM-03: a well-formed stop has no problem", () => {
    assert.equal(stopProblem(stop()), null);
  });

  it("MM-04: a bad or inverted time is reported", () => {
    assert.match(String(stopProblem(stop({ start: "" }))), /giờ/);
    assert.match(
      String(stopProblem(stop({ start: "10:00", end: "10:00" }))),
      /sau giờ bắt đầu/,
    );
  });

  it("MM-05: an item with no assigned member is reported", () => {
    assert.match(
      String(
        stopProblem(
          stop({ items: [{ itemId: "i1", quantity: 1, memberIds: [] }] }),
        ),
      ),
      /thành viên/,
    );
  });
});

describe("manual mode: the whole schedule", () => {
  it("MM-06: no day at all is a problem, and an empty day too", () => {
    assert.equal(manualProblems([]).length, 1);
    assert.equal(manualProblems([{ date: "2026-12-21", stops: [] }]).length, 1);
  });

  it("MM-07: a valid schedule has no problems", () => {
    assert.deepEqual(
      manualProblems([{ date: "2026-12-21", stops: [stop()] }]),
      [],
    );
  });

  it("MM-08: the schedule uses Vietnam time and keeps the user's order", () => {
    const schedule = scheduleFromManualDays([
      {
        date: "2026-12-22",
        stops: [stop({ key: "b", placeId: "p002" }), stop({ key: "a" })],
      },
      { date: "2026-12-21", stops: [stop()] },
    ]);

    // Days sorted by date, stops in the arranged order.
    assert.deepEqual(
      schedule.days.map((day) => day.date),
      ["2026-12-21", "2026-12-22"],
    );
    assert.deepEqual(
      schedule.days[1].stops.map((entry) => entry.placeId),
      ["p002", "p001"],
    );
    assert.equal(
      schedule.days[0].stops[0].startAt,
      "2026-12-21T09:00:00+07:00",
    );
  });

  it("MM-09: an empty day is dropped, since the backend rejects it", () => {
    const schedule = scheduleFromManualDays([
      { date: "2026-12-21", stops: [] },
      { date: "2026-12-22", stops: [stop()] },
    ]);

    assert.equal(schedule.days.length, 1);
  });

  it("MM-10: a stored schedule round-trips into editable days", () => {
    const schedule = scheduleFromManualDays([
      { date: "2026-12-21", stops: [stop()] },
    ]);
    const days = manualDaysFromSchedule(schedule);

    assert.equal(days[0].stops[0].start, "09:00");
    assert.equal(days[0].stops[0].end, "10:30");
    assert.deepEqual(days[0].stops[0].items, [
      { itemId: "i1", quantity: 1, memberIds: ["m1"] },
    ]);
  });

  it("MM-11: an unreadable stored time becomes an empty field, not a guess", () => {
    assert.equal(clockOfIso("not-a-date"), null);
    const days = manualDaysFromSchedule({
      days: [
        {
          date: "2026-12-21",
          stops: [
            {
              placeId: "p001",
              startAt: "broken",
              endAt: "broken",
              selectedItems: [],
            },
          ],
        },
      ],
    });

    assert.equal(days[0].stops[0].start, "");
  });
});

describe("manual mode: reordering", () => {
  const three = () => [
    stop({ key: "a", placeId: "p001" }),
    stop({ key: "b", placeId: "p002" }),
    stop({ key: "c", placeId: "p003" }),
  ];
  const keys = (stops) => stops.map((entry) => entry.key);

  it("MM-15: drag-like moves reorder deterministically in both directions", () => {
    assert.deepEqual(keys(moveStopTo(three(), "a", 2)), ["b", "c", "a"]);
    assert.deepEqual(keys(moveStopTo(three(), "c", 0)), ["c", "a", "b"]);
  });

  it("MM-16: every stop stays present exactly once after any move", () => {
    for (const [key, index] of [
      ["a", 0],
      ["a", 1],
      ["a", 2],
      ["b", 2],
      ["c", 0],
    ]) {
      const result = moveStopTo(three(), key, index);

      assert.equal(result.length, 3);
      assert.deepEqual([...keys(result)].sort(), ["a", "b", "c"]);
      assert.equal(new Set(keys(result)).size, 3);
    }
  });

  it("MM-17: a drop on the original position is a no-op that keeps identity", () => {
    const stops = three();

    assert.equal(moveStopTo(stops, "b", 1), stops);
  });

  it("MM-18: invalid identifiers and positions are rejected safely", () => {
    const stops = three();

    for (const [key, index] of [
      ["missing", 1],
      ["", 0],
      ["a", -1],
      ["a", 1.5],
      ["a", Number.NaN],
      [undefined, 0],
      [null, 0],
    ]) {
      assert.equal(moveStopTo(stops, key, index), stops);
    }
  });

  it("MM-19: an over-large index clamps to the last position", () => {
    assert.deepEqual(keys(moveStopTo(three(), "a", 99)), ["b", "c", "a"]);
  });

  it("MM-20: reordering changes order only, never stop data", () => {
    const stops = three();
    const moved = moveStopTo(stops, "a", 2);

    assert.deepEqual(new Set(moved), new Set(stops));
    for (const original of stops) {
      assert.equal(
        moved.find((entry) => entry.key === original.key),
        original,
      );
    }
  });
});

describe("manual mode: the price preview", () => {
  const prices = new Map([["p001|i1", 100_000]]);

  it("MM-12: each assigned member is charged the whole item, like the backend", () => {
    const one = stop();
    const two = stop({
      items: [{ itemId: "i1", quantity: 1, memberIds: ["m1", "m2"] }],
    });

    assert.equal(stopTotal(one, prices), 100_000);
    assert.equal(stopTotal(two, prices), 200_000);
  });

  it("MM-13: quantity multiplies, and an unknown price counts as zero", () => {
    assert.equal(
      stopTotal(
        stop({ items: [{ itemId: "i1", quantity: 3, memberIds: ["m1"] }] }),
        prices,
      ),
      300_000,
    );
    assert.equal(stopTotal(stop({ placeId: "p999" }), prices), 0);
  });

  it("MM-14: the schedule total sums its stops", () => {
    assert.equal(
      scheduleTotal(
        [
          { date: "2026-12-21", stops: [stop()] },
          { date: "2026-12-22", stops: [stop({ key: "k2" })] },
        ],
        prices,
      ),
      200_000,
    );
  });
});

describe("manual mode: payer per group (P0 regression)", () => {
  const membersByGroup = {
    "group-a": [
      { id: "m1", name: "An" },
      { id: "m2", name: "Binh" },
    ],
    "group-b": [{ id: "m3", name: "Chi" }],
  };

  it("MM-21: choosing any group offers its members as payers, not only the pre-selected one", () => {
    // Regression: the page loaded members only for the cookie-selected group,
    // so picking another group in the form left an empty payer list and every
    // checked item got memberIds [], blocking submission forever.
    assert.deepEqual(
      membersForGroup(membersByGroup, "group-b").map((m) => m.id),
      ["m3"],
    );
    assert.deepEqual(membersForGroup(membersByGroup, "unknown"), []);
    assert.deepEqual(membersForGroup(membersByGroup, ""), []);
  });

  it("MM-22: changing group drops payers who are not in the new group", () => {
    const days = [
      {
        date: "2026-12-21",
        stops: [
          stop({
            items: [
              { itemId: "i1", quantity: 1, memberIds: ["m1", "m3"] },
              { itemId: "i2", quantity: 2, memberIds: ["m2"] },
            ],
          }),
        ],
      },
    ];
    const pruned = pruneStalePayers(days, new Set(["m3"]));

    assert.deepEqual(pruned[0].stops[0].items, [
      { itemId: "i1", quantity: 1, memberIds: ["m3"] },
      { itemId: "i2", quantity: 2, memberIds: [] },
    ]);
    // The pruned item is reported, so the user re-picks instead of saving [].
    assert.ok(stopProblem(pruned[0].stops[0]) !== null);
    assert.equal(days[0].stops[0].items[0].memberIds.length, 2); // input untouched
  });

  it("MM-23: a payer outside the chosen group is reported, a valid one is not", () => {
    const days = [{ date: "2026-12-21", stops: [stop()] }]; // payer m1

    assert.deepEqual(unknownPayerProblems(days, new Set(["m1", "m2"])), []);
    assert.equal(unknownPayerProblems(days, new Set(["m3"])).length, 1);
    // No payer at all is manualProblems' job, not this check's.
    const bare = [
      {
        date: "2026-12-21",
        stops: [
          stop({ items: [{ itemId: "i1", quantity: 1, memberIds: [] }] }),
        ],
      },
    ];
    assert.deepEqual(unknownPayerProblems(bare, new Set(["m3"])), []);
  });

  it("MM-24: a selected payer survives into the schedule sent to the backend", () => {
    const days = [
      {
        date: "2026-12-21",
        stops: [
          stop({
            items: [{ itemId: "i1", quantity: 2, memberIds: ["m3"] }],
          }),
        ],
      },
    ];
    const schedule = scheduleFromManualDays(days);

    assert.deepEqual(schedule.days[0].stops[0].selectedItems, [
      { itemId: "i1", quantity: 2, memberIds: ["m3"] },
    ]);
    assert.deepEqual(manualProblems(days), []);
    assert.deepEqual(unknownPayerProblems(days, new Set(["m3"])), []);
  });
});
