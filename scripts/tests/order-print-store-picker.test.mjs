import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import React from "react";
import ts from "typescript";
import * as selection from "../../src/lib/orders/print-selection.ts";

const stores = [
  { id: "11111111-1111-4111-8111-111111111111", code: "A", name: "ร้านเอ", vehicleNames: ["รถ 1"] },
  { id: "22222222-2222-4222-8222-222222222222", code: "B", name: "ร้านบี", vehicleNames: ["รถ 2"] },
  { id: "33333333-3333-4333-8333-333333333333", code: "C", name: "ร้านซี", vehicleNames: ["รถ 1"] },
];
function harness(document = "packing") {
  const state = []; let cursor = 0; const urls = []; let closed = 0;
  const loaded = { exports: {} };
  const require = createRequire(import.meta.url);
  new Function("require", "exports", "globalThis", ts.transpileModule(readFileSync("src/components/orders/print-order-store-button.tsx", "utf8") + "\nexport { StorePrintDialog };", { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 } }).outputText)(id => {
    if (id === "react") return { useState(initial) { const i = cursor++; if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial; return [state[i], value => { state[i] = typeof value === "function" ? value(state[i]) : value; }]; }, useMemo: fn => fn(), useEffect() {}, useRef: () => ({ current: null }) };
    if (id === "react-dom") return { createPortal: children => children };
    if (id === "next/navigation") return { useRouter: () => ({ push: url => urls.push(url) }) };
    if (id === "@/lib/orders/print-selection") return selection;
    if (id === "react/jsx-runtime") return require(id);
    return new Proxy({}, { get: (_, key) => key });
  }, loaded.exports, { document: { body: {} } });
  function nodes() { cursor = 0; const list = []; function walk(node) { if (!React.isValidElement(node)) return; list.push(node); React.Children.toArray(node.props.children).forEach(walk); } walk(loaded.exports.StorePrintDialog({ document, date: "2026-12-01", endDate: "2026-12-31", stores, onClose() { closed++; } })); return list; }
  function button(text) { const found = nodes().find(n => n.type === "button" && n.props.children === text); assert.ok(found, text); return found; }
  function label(text) { const found = nodes().find(n => n.props["aria-label"] === text); assert.ok(found, text); return found; }
  return { urls, nodes, button, label, get closed() { return closed; } };
}
test("search and vehicle filters preserve multiple selections; printing sends exactly those shops", () => {
  const app = harness(); app.label("เลือก B ร้านบี").props.onChange();
  app.label("ค้นหาร้านก่อนพิมพ์").props.onChange({ target: { value: "ร้านเอ" } });
  assert.equal(app.nodes().filter(n => n.type === "input" && n.props.type === "checkbox").length, 1);
  app.button("เปิดเอกสารที่เลือก").props.onClick();
  assert.equal(new URL(app.urls[0], "https://local.test").searchParams.get("customers"), `${stores[0].id},${stores[2].id}`);
});
test("clear blocks printing; select-all-visible selects only the filtered vehicle", () => {
  const app = harness("vehicle"); app.button("ล้างที่เลือกทั้งหมด").props.onClick();
  assert.equal(app.button("เปิดเอกสารที่เลือก").props.disabled, true);
  app.button("เปิดเอกสารที่เลือก").props.onClick(); assert.equal(app.urls.length, 0);
  app.label("กรองร้านตามรถ").props.onChange({ target: { value: "รถ 2" } });
  app.button("เลือกทั้งหมดที่แสดง").props.onClick(); app.button("เปิดเอกสารที่เลือก").props.onClick();
  assert.equal(new URL(app.urls[0], "https://local.test").searchParams.get("customers"), stores[1].id);
});
test("factory price and packing layout choices survive customer selection; cancel does not navigate", () => {
  const factory = harness("factory"); factory.nodes().find(n => n.type === "input" && n.props.type === "checkbox" && !n.props["aria-label"]).props.onChange({ target: { checked: true } });
  factory.button("เปิดเอกสารที่เลือก").props.onClick(); assert.equal(new URL(factory.urls[0], "https://local.test").searchParams.get("showPrices"), "1");
  const packing = harness(); packing.nodes().filter(n => n.type === "input" && n.props.type === "radio")[1].props.onChange(); packing.button("เปิดเอกสารที่เลือก").props.onClick(); assert.equal(new URL(packing.urls[0], "https://local.test").searchParams.get("layout"), "transposed");
  const cancel = harness(); cancel.label("ปิดเลือกร้านก่อนพิมพ์").props.onClick(); assert.equal(cancel.closed, 1); assert.deepEqual(cancel.urls, []);
});
