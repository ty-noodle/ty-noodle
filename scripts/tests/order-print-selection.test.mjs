import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const loaded = { exports: {} };
new Function("exports", ts.transpileModule(readFileSync("src/lib/orders/print-selection.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText)(loaded.exports);
const { parsePrintCustomerIds, buildOrderPrintUrl } = loaded.exports;
const a = "11111111-1111-4111-8111-111111111111";
const b = "22222222-2222-4222-8222-222222222222";

test("missing selection preserves old links; supplied selections validate and deduplicate", () => {
  assert.equal(parsePrintCustomerIds(undefined), undefined);
  assert.deepEqual(parsePrintCustomerIds(`${a},${b},${a}`), [a, b]);
  for (const value of ["", ",", "invalid", `${a},invalid`]) assert.throws(() => parsePrintCustomerIds(value));
});
test("all print formats preserve date range and the exact selected customers", () => {
  for (const document of ["packing", "vehicle", "factory"]) {
    const url = new URL(buildOrderPrintUrl({ document, date: "2026-12-01", endDate: "2026-12-31", customerIds: [a, b], layout: "transposed", showPrices: true }), "https://local.test");
    assert.equal(url.searchParams.get("date"), "2026-12-01");
    assert.equal(url.searchParams.get("endDate"), "2026-12-31");
    assert.equal(url.searchParams.get("customers"), `${a},${b}`);
    assert.equal(url.searchParams.get("layout"), document === "packing" ? "transposed" : null);
    assert.equal(url.searchParams.get("showPrices"), document === "factory" ? "1" : null);
  }
  assert.throws(() => buildOrderPrintUrl({ document: "packing", date: "2026-12-01", customerIds: [] }));
});
