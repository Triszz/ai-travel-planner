import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import ts from "typescript";

/** What the user is told when Save could not check the weather. */

function loadModule(file) {
  const source = fs.readFileSync(
    new URL(`../${file}`, import.meta.url),
    "utf8",
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: file,
  });
  const mod = { exports: {} };

  new Function("require", "module", "exports", outputText)(
    (specifier) => loadModule(`lib/${specifier.slice(2)}.ts`),
    mod,
    mod.exports,
  );

  return mod.exports;
}

const { forecastNotices, saveWarnings, violationMessage } =
  loadModule("lib/save-state.ts");
const { messageForProblem } = loadModule("lib/problems.ts");

describe("rule sentences at Save", () => {
  const sentence = (code) => violationMessage({ code, path: "", message: "" });

  it("SR-01: an inactive member has its own sentence", () => {
    assert.match(sentence("MEMBER_NOT_ACTIVE"), /không còn trong nhóm/);
  });

  it("SR-02: a non-candidate place is not blamed on its hours alone", () => {
    assert.match(sentence("PLACE_NOT_CANDIDATE"), /giờ mở cửa, giá vé hoặc/);
  });

  it("SR-03: a stop outside the request names both the date and the hours", () => {
    assert.match(sentence("OUTSIDE_REQUEST"), /ngoài ngày hoặc khung giờ/);
  });
});

describe("weather at Save", () => {
  it("SW-01: warns from day 8, not on day 7", () => {
    assert.deepEqual(forecastNotices("2027-01-02", ["2027-01-08"]), []);
    assert.equal(forecastNotices("2027-01-02", ["2027-01-09"]).length, 1);
  });

  it("SW-02: names each unchecked date once", () => {
    const notices = forecastNotices("2027-01-02", [
      "2027-01-02",
      "2027-01-20",
      "2027-01-20",
    ]);

    assert.equal(notices.length, 1);
    assert.match(notices[0], /chưa kiểm tra được mưa/);
  });

  it("SW-03: shows the warnings the backend stored", () => {
    const publication = { publicationId: "p", planRevision: 2 };

    assert.deepEqual(saveWarnings(publication), []);
    assert.match(
      saveWarnings({
        ...publication,
        validator: {
          warnings: [{ code: "WEATHER_OUT_OF_RANGE", date: "2027-01-20" }],
        },
      })[0],
      /ngoài dự báo 7 ngày/,
    );
  });

  it("SW-04: an outage and a stop outside the request have own sentences", () => {
    assert.match(
      messageForProblem({ status: 503, code: "WEATHER_PROVIDER_UNAVAILABLE" }),
      /thời tiết/,
    );
    assert.match(
      violationMessage({ code: "OUTSIDE_REQUEST", path: "", message: "" }),
      /khung giờ/,
    );
  });
});
