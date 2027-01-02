import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);

/** Loads a TypeScript module and its relative imports, without a bundler. */
function loadModule(url) {
  const { outputText } = ts.transpileModule(fs.readFileSync(url, "utf8"), {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  const requireFrom = (specifier) => {
    if (!specifier.startsWith(".")) {
      return nodeRequire(specifier);
    }

    const found = [".tsx", ".ts"]
      .map((extension) => new URL(`${specifier}${extension}`, url))
      .find((candidate) => fs.existsSync(candidate));

    assert.ok(found, `cannot resolve ${specifier}`);
    return loadModule(found);
  };

  new Function("require", "module", "exports", outputText)(
    requireFrom,
    mod,
    mod.exports,
  );
  return mod.exports;
}

const { StopRow } = loadModule(
  new URL("../components/stop-row.tsx", import.meta.url),
);

function renderStop(location) {
  return renderToStaticMarkup(
    createElement(StopRow, {
      index: 0,
      date: "2027-01-10",
      stop: {
        placeId: "p001",
        startAt: "2027-01-10T09:00:00+07:00",
        endAt: "2027-01-10T10:00:00+07:00",
        selectedItems: [],
      },
      placeName: "Bảo tàng",
      location,
      itemNames: new Map(),
      memberNames: new Map(),
    }),
  );
}

describe("a stop on the review page", () => {
  it("shows the address and keeps the place id only in the form field", () => {
    const html = renderStop("Quận 1 · 2 Nguyễn Bỉnh Khiêm");

    assert.match(html, /Quận 1 · 2 Nguyễn Bỉnh Khiêm/);
    assert.match(html, /name="placeId-0" value="p001"/);
    assert.doesNotMatch(html, />p001</);
  });

  it("shows no internal id when the address is unknown", () => {
    assert.doesNotMatch(renderStop(null), />p001</);
  });
});

describe("reloading the shortlist after a conflict", () => {
  // The node runner has no DOM to click in, so this pins the wiring only.
  it("dismisses the answer that was reloaded for, not later ones", () => {
    const source = fs.readFileSync(
      new URL("../components/travel/shortlist-board.tsx", import.meta.url),
      "utf8",
    );

    assert.match(source, /state\.error === null \|\| state === dismissed/);
    assert.match(source, /router\.refresh\(\);\s*setDismissed\(state\);/);
  });
});
