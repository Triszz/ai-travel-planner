import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { photoImageUrl, toPlacePhotoViews } from "./place-photos.ts";

const page = "https://commons.wikimedia.org/wiki/File:War_Remnants_Museum.jpg";

describe("photoImageUrl", () => {
  it("PD-01: resolves a verified Commons file page to its own redirect", () => {
    const url = photoImageUrl(page);

    assert.ok(url);
    assert.match(
      url,
      /^https:\/\/commons\.wikimedia\.org\/wiki\/Special:Redirect\/file\/War_Remnants_Museum\.jpg\?/,
    );
    assert.match(url, /width=960/);
  });

  it("PD-02: rejects unsafe or absent pages without inventing a URL", () => {
    for (const value of [
      undefined,
      null,
      "",
      "images/p001_1.jpg",
      "https://www.flickr.com/photos/dekcuf/3813569499/",
      "javascript:alert(1)",
      "https://commons.wikimedia.org/wiki/File:",
      `${page}#fragment`,
    ]) {
      assert.equal(photoImageUrl(value), null);
    }
  });
});

describe("toPlacePhotoViews", () => {
  it("PD-03: keeps dataset order, attribution and failed-URL markers", () => {
    const views = toPlacePhotoViews([
      {
        page,
        author: "Christophe95",
        license: "CC BY-SA 4.0",
        licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
      },
      {
        page: "images/p999_1.jpg",
        author: "Unknown",
        license: "unknown",
        licenseUrl: null,
      },
    ]);

    assert.equal(views.length, 2);
    assert.equal(views[0].author, "Christophe95");
    assert.ok(views[0].imageUrl);
    assert.equal(views[1].imageUrl, null);
  });
});
