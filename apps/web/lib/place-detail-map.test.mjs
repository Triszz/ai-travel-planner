import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { layoutDetailMap } from "./place-detail-map.ts";

const place = (overrides = {}) => ({
  name: "Bảo tàng Chứng tích Chiến tranh",
  district: "Quận 3",
  address: "28 Võ Văn Tần",
  lat: 10.7795,
  lon: 106.692,
  ...overrides,
});

describe("layoutDetailMap", () => {
  it("DM-01: a real coordinate produces one centred pin and an OSM link", () => {
    const layout = layoutDetailMap(place());

    assert.equal(layout.status, "ready");
    assert.equal(layout.x, 360);
    assert.equal(layout.y, 180);
    assert.match(layout.osmUrl ?? "", /mlat=10\.7795/);
    assert.match(layout.osmUrl ?? "", /mlon=106\.692/);
  });

  it("DM-02: zero is a valid coordinate", () => {
    assert.equal(layoutDetailMap(place({ lat: 0, lon: 0 })).status, "ready");
  });

  it("DM-03: missing, non-finite and out-of-range coordinates draw no pin", () => {
    for (const bad of [undefined, null, NaN, Infinity, 91, -91]) {
      const layout = layoutDetailMap(place({ lat: bad }));

      assert.equal(layout.status, "unavailable");
      assert.equal(layout.x, undefined);
      assert.equal(layout.osmUrl, undefined);
      assert.match(layout.reason ?? "", /Vĩ độ/);
    }

    for (const bad of [undefined, NaN, 181, -181]) {
      const layout = layoutDetailMap(place({ lon: bad }));

      assert.equal(layout.status, "unavailable");
      assert.equal(layout.x, undefined);
      assert.equal(layout.osmUrl, undefined);
      assert.match(layout.reason ?? "", /Kinh độ/);
    }
  });

  it("DM-04: a string coordinate is not treated as a number", () => {
    assert.equal(
      layoutDetailMap(place({ lat: "10.7795" })).status,
      "unavailable",
    );
    assert.equal(
      layoutDetailMap(place({ lon: "106.692" })).status,
      "unavailable",
    );
  });
});
