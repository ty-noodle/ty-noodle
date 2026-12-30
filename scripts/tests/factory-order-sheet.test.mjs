import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import * as printSelection from "../../src/lib/orders/print-selection.ts";

const loadedModule = { exports: {} };
const source = readFileSync("src/components/print/factory-order-sheet-layout.tsx", "utf8");
new Function("require", "exports", ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText)(createRequire(import.meta.url), loadedModule.exports);
const { FactoryOrderSheetLayout } = loadedModule.exports;

const data = {
  organizationName: "T&Y Noodle", dateLabel: "25 พฤศจิกายน 2569",
  products: [
    { id: "p1", sku: "TYN036", name: "เส้นใหญ่", unit: "กก." },
    { id: "p2", sku: "TYN037", name: "เส้นเล็ก", unit: "กก." },
  ],
  vehicles: [{ id: "v1", name: "รถ 1" }, { id: "v2", name: "รถ 2" }],
  qty: [[10, 2.5], [1, 0.5]],
};

test("factory sheet includes the selected date or range inside the document captured for images in both price modes", () => {
  for (const dateLabel of ["25 พฤศจิกายน 2569", "25 พฤศจิกายน 2569 - 26 พฤศจิกายน 2569"]) {
    for (const costs of [undefined, { p1: 12.34, p2: 8.25 }]) {
      const html = renderToStaticMarkup(React.createElement(FactoryOrderSheetLayout, { data: { ...data, dateLabel }, costs }));
      const document = html.match(/<section class="packing-sheet vehicle-summary-sheet">[\s\S]*?<\/section>/)?.[0];
      assert.ok(document, "Image capture must include the document");
      assert.ok(document.includes(`<p class="factory-order-sheet__date">วันที่: ${dateLabel}</p>`));
      assert.equal(document.split(dateLabel).length - 1, 1, "Date should appear once inside the sheet");
    }
  }
});

test("priced factory sheets multiply base-unit quantities across vehicles by product cost and total rounded rows", () => {
  const html = renderToStaticMarkup(React.createElement(FactoryOrderSheetLayout, {
    data, costs: { p1: 12.34, p2: 8.25 },
  }));
  assert.match(html, /<th[^>]*>รวมเงิน \(บาท\)<\/th>/);
  assert.match(html, />154\.25<\/td>/); // 12.5 * 12.34
  assert.match(html, />12\.38<\/td>/); // 1.5 * 8.25 rounded to satang
  assert.match(html, /<tfoot>[\s\S]*รวมทั้งสิ้น[\s\S]*>166\.63<\/td>/);
});

test("unpriced factory sheets retain quantities and omit all price columns and totals", () => {
  const html = renderToStaticMarkup(React.createElement(FactoryOrderSheetLayout, { data }));
  assert.doesNotMatch(html, /<tfoot>|<th[^>]*>รวมเงิน|รวมทั้งสิ้น|154\.25/);
  assert.match(html, />2\.5<\/td>/);
  assert.equal((html.match(/<th\b/g) ?? []).length, 4);
});

test("zero product cost prints zero and missing cost cannot silently print an incorrect total", () => {
  const html = renderToStaticMarkup(React.createElement(FactoryOrderSheetLayout, { data, costs: { p1: 0, p2: 0 } }));
  assert.match(html, /<tfoot>[\s\S]*>0\.00<\/td>/);
  assert.throws(() => renderToStaticMarkup(React.createElement(FactoryOrderSheetLayout, { data, costs: { p1: 10 } })), /ต้นทุน/);
});

test("print choices preserve the date range and only the priced choice requests costs", () => {
  for (const priced of [false, true]) {
    const navigation = [];
    let opens = 0;
    let closes = 0;
    const buttonModule = { exports: {} };
    const buttonSource = readFileSync("src/components/orders/print-factory-order-sheet-button.tsx", "utf8");
    new Function("require", "exports", ts.transpileModule(buttonSource, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    }).outputText)((id) => {
      if (id === "next/navigation") return { useRouter: () => ({ push: (url) => navigation.push(url) }) };
      if (id === "react") return {
        ...React, useId: () => "print-options", useMemo: (fn) => fn(), useState: () => [false, () => {}],
        useRef: () => ({ current: { showModal: () => opens++, close: () => closes++ } }),
      };
      return createRequire(import.meta.url)(id);
    }, buttonModule.exports);
    const tree = buttonModule.exports.PrintFactoryOrderSheetButton({ date: "2026-11-25", endDate: "2026-11-26" });
    const [trigger, dialog] = tree.props.children;
    trigger.props.onClick();
    assert.equal(opens, 1);
    assert.equal(dialog.props["aria-labelledby"], "print-options");
    dialog.props.children[1].props.children[priced ? 1 : 0].props.onClick();
    assert.equal(closes, 1);
    assert.deepEqual(navigation, [`/orders/factory-order-sheet?date=2026-11-25&endDate=2026-11-26${priced ? "&showPrices=1" : ""}`]);
  }
});

test("print page reads current product costs scoped to the organization only when prices are requested", async () => {
  const customerId = "11111111-1111-4111-8111-111111111111";
  for (const showPrices of [undefined, "1"]) {
    const queries = [];
    const pageModule = { exports: {} };
    const pageSource = readFileSync("src/app/(workspace)/orders/factory-order-sheet/page.tsx", "utf8");
    const query = {
      select(columns) { queries.push(["select", columns]); return this; },
      eq(column, value) { queries.push(["eq", column, value]); return this; },
      async in(column, ids) { queries.push(["in", column, ids]); return { data: [{ id: "p1", cost_price: 12.34 }, { id: "p2", cost_price: 8.25 }], error: null }; },
    };
    new Function("require", "exports", ts.transpileModule(pageSource, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    }).outputText)((id) => {
      if (id === "@/lib/auth/authorization") return { requireAnyRole: async () => ({ organizationId: "org1" }) };
      if (id === "@/lib/orders/vehicle-product-summary") return { getVehicleProductSummaryData: async (...args) => { assert.deepEqual(args, ["org1", "2026-11-25", "2026-11-25", [customerId]]); return data; } };
      if (id === "@/lib/orders/print-selection") return printSelection;
      if (id === "@/lib/supabase/admin") return { getSupabaseAdmin: () => ({ from: (table) => { queries.push(["from", table]); return query; } }) };
      if (id === "@/components/print/factory-order-sheet-layout") return { FactoryOrderSheetLayout };
      if (id.startsWith("@/")) return new Proxy({}, { get: () => () => null });
      return createRequire(import.meta.url)(id);
    }, pageModule.exports);
    const wrapper = await pageModule.exports.default({ searchParams: Promise.resolve({ date: "2026-11-25", showPrices, customers: customerId }) });
    const page = await wrapper.props.children.type(wrapper.props.children.props);
    function findSheet(element) {
      if (!React.isValidElement(element)) return null;
      if (element.type === FactoryOrderSheetLayout) return element;
      return React.Children.toArray(element.props.children).map(findSheet).find(Boolean);
    }
    const sheet = findSheet(page);
    assert.ok(sheet);
    assert.deepEqual(sheet.props.costs, showPrices ? { p1: 12.34, p2: 8.25 } : undefined);
    assert.deepEqual(queries, showPrices ? [
      ["from", "products"], ["select", "id, cost_price"], ["eq", "organization_id", "org1"], ["in", "id", ["p1", "p2"]],
    ] : []);
  }
});
