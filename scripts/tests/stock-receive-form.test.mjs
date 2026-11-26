import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import React from "react";
import ts from "typescript";
import * as receipts from "../../src/lib/stock/receipt-items.ts";

function harness() {
  const states = []; const saves = []; let cursor = 0;
  const loaded = { exports: {} };
  new Function("require", "exports", "setTimeout", ts.transpileModule(readFileSync("src/components/settings/stock-receive-form.tsx", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 },
  }).outputText)((id) => {
    if (id === "react") return { ...React, useEffect() {}, useEffectEvent: (fn) => fn, useMemo: (fn) => fn(), useDeferredValue: (value) => value, useRef: () => ({ current: null }), startTransition: (fn) => fn(),
      useActionState: () => [{ status: "idle" }, (form) => saves.push(form), false],
      useState(initial) { const index = cursor++; if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial; return [states[index], (next) => { states[index] = typeof next === "function" ? next(states[index]) : next; }]; },
    };
    if (id === "next/navigation") return { useRouter: () => ({ replace() {}, refresh() {} }) };
    if (id === "next/image") return { default: "img" };
    if (id === "@/lib/stock/receipt-items") return receipts;
    if (id === "@/components/settings/stock-receipt-item-fields") return { StockReceiptItemFields: "draft-fields" };
    if (id === "@/components/ui/thai-date-picker") return { ThaiDatePicker: "date-picker" };
    if (id.includes("/settings/stock/actions")) return { receiveStockAction() {} };
    return createRequire(import.meta.url)(id);
  }, loaded.exports, () => {});
  const props = { returnHref: "/settings/stock", suppliers: [{ id: "s1", name: "โรงงาน A", productIds: ["p1", "p2"] }, { id: "s2", name: "โรงงาน B", productIds: ["p2"] }], products: [
    { id: "p1", name: "ผัดไท", sku: "A", unit: "kg", categoryName: "ผัดไท", isActive: true, costPrice: 20, onHandQuantity: 70 },
    { id: "p2", name: "เส้นเล็ก", sku: "B", unit: "kg", categoryName: "เส้นเล็ก", isActive: true, costPrice: 25, onHandQuantity: 890 },
  ] };
  function elements(node) { if (!React.isValidElement(node)) return []; return [node, ...React.Children.toArray(node.props.children).flatMap(elements)]; }
  const app = {
    saves, render() { cursor = 0; return elements(loaded.exports.StockReceiveForm(props)); },
    click(text) { const node = app.render().find((node) => node.type === "button" && React.Children.toArray(node.props.children).includes(text)); assert.ok(node, `Missing button: ${text}`); node.props.onClick(); },
    label(label) { const node = app.render().find((node) => node.props["aria-label"] === label); assert.ok(node, `Missing control: ${label}`); return node; },
    supplier(id) { app.render().find((node) => node.type === "input" && node.props.type === "radio" && node.props.value === id).props.onChange(); },
    start() { app.click("เลือกสินค้า"); app.supplier("s1"); app.click("ใช้โรงงานนี้"); app.click("เลือกสินค้า"); app.label("เลือก ผัดไท").props.onChange(); },
    draft(field, value) { app.render().find((node) => node.type === "draft-fields").props.onChange(field, value); },
  };
  return app;
}

test("factory selection stays a draft until confirmed; confirming the same factory preserves quantities", () => {
  const app = harness(); app.start(); app.draft("quantity", "1000");
  app.click("แก้ไข"); app.render().find((node) => node.type === "button" && node.props["aria-labelledby"] === "receive-supplier-label receive-supplier-value").props.onClick(); app.supplier("s2"); app.label("ปิดเลือกโรงงาน").props.onClick();
  app.click("เลือกสินค้า"); assert.equal(app.render().find((node) => node.type === "draft-fields").props.value.quantity, "1000");
  app.click("แก้ไข"); app.render().find((node) => node.type === "button" && node.props["aria-labelledby"] === "receive-supplier-label receive-supplier-value").props.onClick(); app.click("ใช้โรงงานนี้"); app.click("เลือกสินค้า");
  assert.equal(app.label("เลือก ผัดไท").props.checked, true);
  app.click("แก้ไข"); app.render().find((node) => node.type === "button" && node.props["aria-labelledby"] === "receive-supplier-label receive-supplier-value").props.onClick(); app.supplier("s2"); app.click("ใช้โรงงานนี้"); app.click("เลือกสินค้า");
  assert.ok(!app.render().some((node) => node.props["aria-label"] === "เลือก ผัดไท"));
  assert.equal(app.label("เลือก เส้นเล็ก").props.checked, false);
});

test("search preserves selections; review and submission retain paid and bonus rows plus notes", () => {
  const app = harness(); app.start(); app.draft("quantity", "1000"); app.draft("bonusQuantity", "100");
  app.label("ค้นหาสินค้า").props.onChange({ target: { value: "B" } }); assert.ok(!app.render().some((node) => node.type === "draft-fields"));
  app.click("ตรวจสอบ");
  assert.ok(app.render().some((node) => React.Children.toArray(node.props.children).join("").includes("(แถม)")));
  app.label("หมายเหตุ").props.onChange({ target: { value: "ตรวจสอบครบแล้ว" } });
  app.click("แก้ไขสินค้า"); app.label("ค้นหาสินค้า").props.onChange({ target: { value: "" } });
  assert.equal(app.render().find((node) => node.type === "draft-fields").props.value.bonusQuantity, "100");
  app.click("ตรวจสอบ"); app.click("บันทึกรับเข้า");
  assert.equal(app.saves[0].get("supplierId"), "s1"); assert.equal(app.saves[0].get("notes"), "ตรวจสอบครบแล้ว");
  assert.deepEqual(JSON.parse(app.saves[0].get("itemsJson")), [{ productId: "p1", quantityReceived: 1000, unit: "kg", unitCost: 20, isBonus: false }, { productId: "p1", quantityReceived: 100, unit: "kg", unitCost: 0, isBonus: true }]);
});

test("an empty or negative quantity cannot advance to review", () => {
  const app = harness(); app.start(); app.click("ตรวจสอบ"); assert.ok(app.render().some((node) => node.props.role === "alert"));
  app.draft("quantity", "-1"); app.click("ตรวจสอบ"); assert.ok(app.render().some((node) => node.type === "draft-fields")); assert.equal(app.saves.length, 0);
});


test("closing the form prevents a late second submission", () => {
  const app = harness(); app.start(); app.draft("quantity", "1000"); app.click("ตรวจสอบ");
  app.label("ปิดหน้าต่าง").props.onClick(); app.click("บันทึกรับเข้า"); assert.equal(app.saves.length, 0);
});
