import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { formatCoordinate, layoutVisitMap } from "./visit-map.ts";

/** The visit map layout. Run with `npm run test` in `apps/web`. */

const point = (placeId, lat, lon, name = placeId) => ({
  placeId,
  name,
  district: "Quận 1",
  lat,
  lon,
});

const viewport = { width: 200, height: 100, padding: 0 };

describe("layoutVisitMap", () => {
  it("VM-01: an empty visit list draws nothing and says so", () => {
    const layout = layoutVisitMap([], viewport);

    assert.deepEqual(layout.markers, []);
    assert.deepEqual(layout.skipped, []);
    assert.equal(layout.bounds, null);
  });

  it("VM-02: north is up and east is right", () => {
    const layout = layoutVisitMap(
      [point("south", 10.0, 106.0), point("north-east", 11.0, 107.0)],
      viewport,
    );

    const south = layout.markers.find((m) => m.places[0].placeId === "south");
    const northEast = layout.markers.find(
      (m) => m.places[0].placeId === "north-east",
    );

    assert.ok(south.y > northEast.y, "the southern place is lower on the page");
    assert.ok(northEast.x > south.x, "the eastern place is further right");
  });

  it("VM-03: the box is filled edge to edge", () => {
    const layout = layoutVisitMap(
      [point("a", 10, 106), point("b", 11, 107)],
      viewport,
    );

    const xs = layout.markers.map((m) => m.x).sort((a, b) => a - b);
    const ys = layout.markers.map((m) => m.y).sort((a, b) => a - b);

    assert.equal(xs[0], 0);
    assert.equal(xs[xs.length - 1], 200);
    assert.equal(ys[0], 0);
    assert.equal(ys[ys.length - 1], 100);
  });

  it("VM-04: a single place is centred, not divided by zero", () => {
    const layout = layoutVisitMap([point("only", 10.5, 106.5)], viewport);

    assert.equal(layout.markers.length, 1);
    assert.equal(layout.markers[0].x, 100);
    assert.equal(layout.markers[0].y, 50);
    assert.ok(Number.isFinite(layout.markers[0].x));
    assert.ok(Number.isFinite(layout.markers[0].y));
  });

  it("VM-05: a missing coordinate is skipped with a reason, never drawn", () => {
    const layout = layoutVisitMap(
      [point("ok", 10.5, 106.5), point("no-lat", null, 106.5)],
      viewport,
    );

    assert.equal(layout.markers.length, 1);
    assert.equal(layout.skipped.length, 1);
    assert.match(layout.skipped[0].reason, /vĩ độ/);
  });

  it("VM-06: an impossible coordinate is skipped", () => {
    const layout = layoutVisitMap(
      [
        point("ok", 10.5, 106.5),
        point("bad", 91, 106.5),
        point("bad2", 10.5, 181),
      ],
      viewport,
    );

    assert.equal(layout.markers.length, 1);
    assert.equal(layout.skipped.length, 2);
  });

  it("VM-07: NaN and Infinity are not drawn", () => {
    const layout = layoutVisitMap(
      [
        point("nan", Number.NaN, 106.5),
        point("inf", 10.5, Number.POSITIVE_INFINITY),
      ],
      viewport,
    );

    assert.equal(layout.markers.length, 0);
    assert.equal(layout.skipped.length, 2);
    assert.equal(layout.bounds, null);
  });

  it("VM-08: 0,0 is a real place, not a missing value", () => {
    const layout = layoutVisitMap([point("origin", 0, 0)], viewport);

    assert.equal(layout.markers.length, 1);
    assert.equal(layout.skipped.length, 0);
    assert.deepEqual(layout.bounds, {
      minLat: 0,
      maxLat: 0,
      minLon: 0,
      maxLon: 0,
    });
  });

  it("VM-09: places at one coordinate become one marker with a count", () => {
    const layout = layoutVisitMap(
      [
        point("a", 10.5, 106.5),
        point("b", 10.5, 106.5),
        point("c", 10.8, 106.8),
      ],
      viewport,
    );

    assert.equal(layout.markers.length, 2);

    const grouped = layout.markers.find((m) => m.places.length === 2);
    assert.deepEqual(grouped.places.map((p) => p.placeId).sort(), ["a", "b"]);
  });

  it("VM-10: every marker keeps the place it stands for", () => {
    const layout = layoutVisitMap(
      [point("p001", 10.5, 106.5, "Quán Một")],
      viewport,
    );

    assert.equal(layout.markers[0].places[0].placeId, "p001");
    assert.equal(layout.markers[0].places[0].name, "Quán Một");
  });

  it("VM-11: the padding keeps pins inside the box", () => {
    const layout = layoutVisitMap([point("a", 10, 106), point("b", 11, 107)], {
      width: 200,
      height: 100,
      padding: 20,
    });

    for (const marker of layout.markers) {
      assert.ok(marker.x >= 20 && marker.x <= 180);
      assert.ok(marker.y >= 20 && marker.y <= 80);
    }
  });
});

describe("formatCoordinate", () => {
  it("VM-12: four decimals, about 11 m, never more precision than the data", () => {
    assert.equal(formatCoordinate(10.77694), "10.7769");
    assert.equal(formatCoordinate(10.77696), "10.7770");
    assert.equal(formatCoordinate(0), "0.0000");
  });
});
