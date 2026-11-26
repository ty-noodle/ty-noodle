import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import React from "react";
import ts from "typescript";

function harness(failSave = false) {
  const states = [];
  const saves = [];
  const tasks = [];
  let cursor = 0;
  let closed = 0;
  let saved = 0;
  const loaded = { exports: {} };
  const source = readFileSync("src/components/settings/supplier-products-dialog.tsx", "utf8");
  new Function("require", "exports", "confirm", ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 },
  }).outputText)((id) => {
    if (id === "react") return {
      ...React, useEffect() {}, useId: () => "picker", useRef: () => ({ current: null }),
      useState(initial) {
        const index = cursor++;
        if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
        return [states[index], (next) => { states[index] = typeof next === "function" ? next(states[index]) : next; }];
      },
      useTransition: () => [false, (fn) => tasks.push(fn())],
    };
    if (id === "@/app/(workspace)/settings/suppliers/actions") return {
      saveSupplierProductsAction: async (supplier, ids) => { saves.push([supplier, ids]); return { status: failSave ? "error" : "success", message: failSave ? "save failed" : "saved" }; },
    };
    return createRequire(import.meta.url)(id);
  }, loaded.exports, () => false);
  const props = {
    supplier: { id: "supplier", name: "โรงงานมิตรภาพ" }, linkedProductIds: ["p2"],
    products: [
      { id: "p1", name: "ผัดไท", sku: "TYN030", unit: "กก.", categoryName: "ผัดไท" },
      { id: "p2", name: "วุ้นเส้น", sku: "TYN050", unit: "กก.", categoryName: "วุ้นเส้น" },
      { id: "p3", name: "ผัดไทพิเศษ", sku: "TYN031", unit: "กก.", categoryName: "ผัดไท" },
    ],
    onClose: () => closed++, onSaved: () => saved++,
  };
  function elements(node) {
    if (!React.isValidElement(node)) return [];
    return [node, ...React.Children.toArray(node.props.children).flatMap(elements)];
  }
  return {
    render() { cursor = 0; return elements(loaded.exports.SupplierProductsDialog(props)); },
    saves, tasks, get closed() { return closed; }, get saved() { return saved; },
  };
}

test("selection survives searches and categories; select-all changes only visible products", async () => {
  const app = harness();
  let nodes = app.render();
  assert.equal(nodes.find((node) => node.type === "input" && node.props["aria-label"] === "วุ้นเส้น").props.checked, true);
  nodes.find((node) => node.type === "input" && node.props.type === "search").props.onChange({ target: { value: "TYN030" } });
  nodes = app.render();
  assert.equal(nodes.filter((node) => node.type === "input" && node.props.type === "checkbox").length, 1);
  nodes.find((node) => node.type === "button" && node.props.children === "เลือกทั้งหมด").props.onClick();
  nodes = app.render();
  nodes.find((node) => node.type === "input" && node.props.type === "search").props.onChange({ target: { value: "" } });
  nodes = app.render();
  nodes.find((node) => node.type === "button" && node.props.children === "วุ้นเส้น").props.onClick();
  nodes = app.render();
  nodes.find((node) => node.type === "button" && node.props.children === "ยกเลิกเลือกทั้งหมด").props.onClick();
  nodes = app.render();
  nodes.find((node) => node.type === "button" && node.props.children === "บันทึก").props.onClick();
  await Promise.all(app.tasks);
  assert.deepEqual(app.saves, [["supplier", ["p1"]]]);
  assert.equal(app.saved, 1);
});

test("failed save keeps selection and displays an error; closing dirty selection requires confirmation", async () => {
  const app = harness(true);
  let nodes = app.render();
  nodes.find((node) => node.type === "input" && node.props["aria-label"] === "ผัดไท").props.onChange();
  nodes = app.render();
  nodes.find((node) => node.type === "button" && node.props["aria-label"] === "ปิด").props.onClick();
  assert.equal(app.closed, 0);
  nodes.find((node) => node.type === "button" && node.props.children === "บันทึก").props.onClick();
  await Promise.all(app.tasks);
  nodes = app.render();
  assert.equal(nodes.find((node) => node.props.role === "alert").props.children, "save failed");
  assert.equal(nodes.find((node) => node.type === "input" && node.props["aria-label"] === "ผัดไท").props.checked, true);
  assert.equal(app.saved, 0);
});
