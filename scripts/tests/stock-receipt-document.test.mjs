import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import * as dates from "../../src/lib/utils/date.ts";

const loaded = { exports: {} };
new Function("require", "exports", ts.transpileModule(readFileSync("src/components/settings/stock-receipt-document.tsx", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
}).outputText)((id) => {
  if (id === "next/image") return { default: (props) => React.createElement("img", props) };
  if (id === "@/lib/utils/date") return dates;
  return createRequire(import.meta.url)(id);
}, loaded.exports);

test("receipt image document separates the gift line at zero without adding to the bill total", () => {
  const common = { productId: "p", productName: "สินค้า A", unit: "kg", sku: "A" };
  const detail = { receiptNumber: "TEST-RCV", receivedAt: "2026-11-25T00:00:00Z", supplierName: "โรงงาน A", totalAmount: 20000,
    items: [{ ...common, quantityReceived: 1000, unitCost: 20, lineTotal: 20000, isBonus: false }, { ...common, quantityReceived: 100, unitCost: 0, lineTotal: 0, isBonus: true }] };
  const html = renderToStaticMarkup(React.createElement(loaded.exports.StockReceiptDocument, { detail }));
  assert.ok(html.includes("สินค้า A (แถม)"), "Gift line needs an explicit label");
  assert.equal((html.match(/<tbody>[\s\S]*<\/tbody>/)?.[0].match(/<tr\b/g) ?? []).length, 2);
  assert.ok(html.includes(">1,000</td>"));
  assert.ok(html.includes(">100</td>"));
  assert.ok(html.includes(">0.00</td>"));
  assert.equal((html.match(/20,000\.00/g) ?? []).length, 2, "Paid line and grand total must both be 20000");
  assert.ok(html.includes("1,100"));
  assert.ok(html.includes("18.18"));
  assert.ok(!html.includes("แก้ไขรายการนี้"), "Export document must not include editing controls");
});


test("receipt averages stay separate for different products and units", () => {
  const detail = { receiptNumber: "RCV", receivedAt: "2026-11-25T00:00:00Z", supplierName: "A", totalAmount: 150,
    items: [{ productId: "p", productName: "เส้น", unit: "kg", quantityReceived: 10, lineTotal: 100 }, { productId: "p", productName: "เส้น", unit: "ถุง", quantityReceived: 2, lineTotal: 50 }] };
  const html = renderToStaticMarkup(React.createElement(loaded.exports.StockReceiptDocument, { detail }));
  assert.match(html, /10 กก\./); assert.match(html, /2 ถุง/); assert.match(html, /10\.00 บาท\/กก\./); assert.match(html, /25\.00 บาท\/ถุง/);
});


test("a cancelled receipt carries its void status inside the exported document", () => {
  const html = renderToStaticMarkup(React.createElement(loaded.exports.StockReceiptDocument, { detail: { receiptNumber: "CANCELLED", receivedAt: "2026-11-27T00:00:00Z", cancelledAt: "2026-11-27T01:00:00Z", supplierName: "A", totalAmount: 0, items: [] } }));
  assert.match(html, /ยกเลิกแล้ว/); assert.match(html, /ไม่นำไปรวมสต็อกและยอดรับเข้า/);
});
