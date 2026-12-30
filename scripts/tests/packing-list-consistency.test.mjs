import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import React from "react";
import ts from "typescript";
import * as printSelection from "../../src/lib/orders/print-selection.ts";

function harness({ size = 1201, failPage = -1 } = {}) {
  const calls = [];
  const product = { id: "hidden", name: "น้ำกระเทียมดอง แม่บัวหลวง", sku: "TYN058", is_active: false, metadata: { deleted: true, packing_list_name: "น้ำกระเทียม แม่บัวหลวง" } };
  const orders = Array.from({ length: size }, (_, i) => ({ id: String(i), order_date: "2026-12-29", customers: { id: i % 2 === 0 ? "11111111-1111-4111-8111-111111111111" : "22222222-2222-4222-8222-222222222222", name: "ร้าน", customer_code: "C", default_vehicle_id: "v", vehicles: { name: "รถ" } }, delivery_notes: [], order_items: [{ product_id: product.id, products: product, quantity: 1, sale_unit_label: "โหล" }] }));
  const tables = { products: [product], vehicles: [{ id: "v", name: "รถ" }], product_categories: [], product_category_items: [] };
  const admin = { from(table) {
    const call = { table, filters: [], sorts: [] }; calls.push(call);
    const query = { select() { return query; }, eq(...args) { call.filters.push(["eq", ...args]); return query; }, neq(...args) { call.filters.push(["neq", ...args]); return query; }, gte(...args) { call.filters.push(["gte", ...args]); return query; }, lte(...args) { call.filters.push(["lte", ...args]); return query; }, in(...args) { call.filters.push(["in", ...args]); return query; }, order(column) { call.sorts.push(column); return query; }, range(a, b) { call.range = [a, b]; return query; }, then(resolve, reject) {
      if (table !== "orders") return Promise.resolve({ data: tables[table], error: null }).then(resolve, reject);
      const [a, b] = call.range ?? [0, 999];
      return Promise.resolve({ data: orders.filter(o => !call.filters.some(f => f[0] === "in") || call.filters.find(f => f[0] === "in")[2].includes(o.customers.id)).slice(a, b + 1), error: a / 500 === failPage ? { message: "order page failed" } : null }).then(resolve, reject);
    } }; return query;
  } };
  const loaded = { exports: {} };
  new Function("require", "exports", ts.transpileModule(readFileSync("src/app/(workspace)/orders/packing-list/page.tsx", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 } }).outputText)(id => {
    if (id === "@/lib/auth/authorization") return { requireAnyRole: async () => ({ organizationId: "org" }) };
    if (id === "@/lib/supabase/admin") return { getSupabaseAdmin: () => admin };
    if (id === "@/lib/products/sort-by-category") return { sortProductsByCategory: products => products };
    if (id === "@/lib/settings/customer-order") return { compareCustomerOrder: () => 0 };
    if (id === "@/lib/orders/print-selection") return printSelection;
    if (id === "@/components/print/packing-list-layout") return { PackingListLayout: "packing-layout" };
    if (id.startsWith("@/") || id.startsWith("./")) return new Proxy({}, { get: (_, key) => key });
    return createRequire(import.meta.url)(id);
  }, loaded.exports);
  return { calls, async load(layout = "standard", customers) {
    const wrapper = await loaded.exports.default({ searchParams: Promise.resolve({ date: "2026-12-01", endDate: "2026-12-31", layout, customers }) });
    const page = await wrapper.props.children.type(wrapper.props.children.props);
    const sheets = [];
    function walk(node) { if (!React.isValidElement(node)) return; if (node.type === "packing-layout") sheets.push(node.props); React.Children.toArray(node.props.children).forEach(walk); }
    walk(page); return sheets;
  } };
}

test("both packing layouts keep all monthly orders beyond 1000 and use hidden product metadata", async () => {
  for (const layout of ["standard", "transposed"]) {
    const app = harness(); const sheets = await app.load(layout);
    assert.equal(sheets.length, 1);
    assert.equal(sheets[0].data.products[0].name, "น้ำกระเทียม แม่บัวหลวง");
    assert.equal(sheets[0].data.products[0].unit, "โหล");
    assert.equal(sheets[0].data.qty.flat().reduce((sum, n) => sum + n, 0), 1201);
    const pages = app.calls.filter(c => c.table === "orders");
    assert.deepEqual(pages.map(c => c.range), [[0, 499], [500, 999], [1000, 1499]]);
    for (const page of pages) { assert.deepEqual(page.sorts, ["order_date", "id"]); assert.deepEqual(page.filters, [["eq", "organization_id", "org"], ["neq", "status", "cancelled"], ["gte", "order_date", "2026-12-01"], ["lte", "order_date", "2026-12-31"]]); }
  }
});
test("packing list fails instead of printing partial quantities if a later page fails", async () => {
  await assert.rejects(harness({ failPage: 1 }).load(), /order page failed/);
});

test("both packing layouts include only selected customers across all pages", async () => {
  const selected = "11111111-1111-4111-8111-111111111111";
  for (const layout of ["standard", "transposed"]) {
    const app = harness(); const [sheet] = await app.load(layout, selected);
    assert.equal(sheet.data.qty.flat().reduce((sum, n) => sum + n, 0), 601);
    for (const call of app.calls.filter(c => c.table === "orders")) assert.deepEqual(call.filters.find(f => f[0] === "in"), ["in", "customer_id", [selected]]);
  }
  assert.deepEqual(await harness().load("standard", "33333333-3333-4333-8333-333333333333"), []);
  await assert.rejects(harness().load("standard", ""), /รายชื่อร้านค้าที่เลือกไม่ถูกต้อง/);
});
