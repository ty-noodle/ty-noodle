import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import React from "react";
import ts from "typescript";

function harness() {
  const selection = { quantity: "10", unitPrice: "29.5", unitId: null, isPriceLocked: true };
  const updates = [];
  const require = createRequire(import.meta.url);
  function load(path, extra = "") {
    const out = { exports: {} };
    const source = ts.transpileModule(readFileSync(path, "utf8") + extra, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 } }).outputText;
    new Function("require", "exports", source)((id) => {
      if (id === "react") return { ...React, default: React };
      if (id.startsWith("@/lib/")) return load("src/" + id.slice(2) + ".ts");
      if (id === "react/jsx-runtime") return require(id);
      return new Proxy({}, { get: (_, key) => key });
    }, out.exports);
    return out.exports;
  }
  const Card = load("src/components/orders/create-order-modal.tsx", "\nexport { ProductRow };\n").ProductRow.type;
  const props = { product: { id: "p", name: "เส้นเล็ก", sku: "P", unit: "kg", saleUnits: [], baseCostPrice: 28, stockQuantity: 20 }, isSelected: true, selection, priceMap: {}, addedCount: 0, noCustomer: true, onSelect() {}, onUpdateSelection(id, field, value) { updates.push([id, field, value]); selection[field] = value; } };
  function nodes() { const list = []; function walk(n) { if (!n || typeof n !== "object") return; if (Array.isArray(n)) return n.forEach(walk); list.push(n); walk(n.props?.children); } walk(Card(props)); return list; }
  function byLabel(label) { const node = nodes().find(n => n.props?.["aria-label"] === label); assert.ok(node, label); return node; }
  return { selection, updates, nodes, byLabel };
}

test("inline price can be unlocked, edited and locked again without changing quantity", () => {
  const app = harness(); assert.equal(app.byLabel("ราคาต่อหน่วย เส้นเล็ก").props.disabled, true);
  app.byLabel("ปลดล็อกราคา เส้นเล็ก").props.onClick();
  assert.equal(app.byLabel("ราคาต่อหน่วย เส้นเล็ก").props.disabled, false);
  app.byLabel("ราคาต่อหน่วย เส้นเล็ก").props.onChange({ target: { value: "30.25" } });
  app.byLabel("ล็อกราคา เส้นเล็ก").props.onClick();
  assert.equal(app.selection.unitPrice, "30.25"); assert.equal(app.selection.quantity, "10");
  assert.equal(app.byLabel("ราคาต่อหน่วย เส้นเล็ก").props.disabled, true);
  assert.ok(app.updates.some(([id, field, value]) => id === "p" && field === "unitPrice" && value === "30.25"));
});
test("quantity can still be typed or changed with plus and minus", () => {
  const app = harness(); app.byLabel("จำนวน เส้นเล็ก").props.onChange({ target: { value: "12" } });
  assert.equal(app.selection.quantity, "12"); app.byLabel("เพิ่มจำนวน เส้นเล็ก").props.onClick();
  assert.equal(app.selection.quantity, "13"); app.byLabel("ลดจำนวน เส้นเล็ก").props.onClick(); assert.equal(app.selection.quantity, "12");
});
