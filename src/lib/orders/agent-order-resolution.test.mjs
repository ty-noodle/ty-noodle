import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAgentStockList,
  resolveCustomerMatch,
  resolveItemUnitPrice,
  resolveProductMatch,
  resolveSaleUnitMatch,
} from "./agent-order-resolution.ts";

const customers = [
  { id: "c1", code: "TYS001", name: "ร้านก๋วยเตี๋ยวเจ๊หมวย", sortOrder: 1 },
  { id: "c2", code: "TYS002", name: "ร้านเจ๊หมวย สาขา 2", sortOrder: 2 },
  { id: "c3", code: "TYS003", name: "ก๋วยเตี๋ยวเรือลุงพล", sortOrder: 3 },
];

const products = [
  {
    id: "p1",
    sku: "ND-001",
    name: "เส้นเล็ก",
    unit: "กิโล",
    stockQuantity: 40,
    saleUnits: [
      { id: "u1", label: "กิโล", baseUnitQuantity: 1, isDefault: true, minOrderQty: 1, stepOrderQty: 1 },
      { id: "u2", label: "กระสอบ 10 โล", baseUnitQuantity: 10, isDefault: false, minOrderQty: 1, stepOrderQty: 1 },
    ],
  },
  {
    id: "p2",
    sku: "ND-002",
    name: "เส้นใหญ่",
    unit: "กิโล",
    stockQuantity: 4,
    saleUnits: [
      { id: "u3", label: "กิโล", baseUnitQuantity: 1, isDefault: true, minOrderQty: 1, stepOrderQty: null },
    ],
  },
];

test("resolves customer by id, case-insensitive code, exact normalized name, or unique query", () => {
  assert.equal(resolveCustomerMatch(customers, { customerId: "c3" }).customer?.id, "c3");
  assert.equal(resolveCustomerMatch(customers, { customerCode: "tys001" }).customer?.id, "c1");
  assert.equal(resolveCustomerMatch(customers, { customerQuery: "ก๋วยเตี๋ยวเรือ ลุงพล" }).customer?.id, "c3");
  assert.equal(resolveCustomerMatch(customers, { customerQuery: "ลุงพล" }).customer?.id, "c3");
});

test("reports ambiguous or missing customer queries clearly", () => {
  const ambiguous = resolveCustomerMatch(customers, { customerQuery: "เจ๊หมวย" });
  assert.equal(ambiguous.customer, null);
  assert.ok(ambiguous.error?.includes("หลายรายการ"));
  assert.equal(ambiguous.candidates?.length, 2);

  const missing = resolveCustomerMatch(customers, { customerQuery: "ร้านไม่มีอยู่จริง" });
  assert.equal(missing.customer, null);
  assert.ok(missing.error?.includes("ไม่พบร้านค้า"));
});

test("resolves product by id, sku, or unique query and flags ambiguity", () => {
  assert.equal(resolveProductMatch(products, { sku: "nd-002" }).product?.id, "p2");
  assert.equal(resolveProductMatch(products, { productQuery: "เส้นเล็ก" }).product?.id, "p1");

  const ambiguous = resolveProductMatch(products, { productQuery: "เส้น" });
  assert.equal(ambiguous.product, null);
  assert.equal(ambiguous.candidates?.length, 2);
});

test("resolves sale unit by id, label, or default", () => {
  assert.equal(resolveSaleUnitMatch(products[0], { saleUnitLabel: "กระสอบ 10 โล" }).saleUnit?.id, "u2");
  assert.equal(resolveSaleUnitMatch(products[0], {}).saleUnit?.id, "u1");
  assert.ok(resolveSaleUnitMatch(products[0], { saleUnitId: "missing" }).error);
});

test("resolves item unit price from explicit override, customer unit price, product price, or missing", () => {
  const prices = { u1: 32, p2: 28 };
  assert.deepEqual(
    resolveItemUnitPrice({ explicitUnitPrice: 35, customerPriceByKey: prices, productId: "p1", saleUnitId: "u1" }),
    { unitPrice: 35, priceSource: "explicit" },
  );
  assert.deepEqual(
    resolveItemUnitPrice({ customerPriceByKey: prices, productId: "p1", saleUnitId: "u1" }),
    { unitPrice: 32, priceSource: "customer_price" },
  );
  assert.deepEqual(
    resolveItemUnitPrice({ customerPriceByKey: prices, productId: "p2", saleUnitId: "u3" }),
    { unitPrice: 28, priceSource: "customer_price" },
  );
  assert.deepEqual(
    resolveItemUnitPrice({ customerPriceByKey: prices, productId: "p1", saleUnitId: "u2" }),
    { unitPrice: null, priceSource: "missing" },
  );
});

test("builds stock summary with available quantity and low-stock filtering", () => {
  const all = buildAgentStockList([
    { id: "p1", sku: "ND-001", name: "เส้นเล็ก", unit: "กิโล", onHandQuantity: 40, reservedQuantity: 5, isActive: true, categoryName: "เส้น" },
    { id: "p2", sku: "ND-002", name: "เส้นใหญ่", unit: "กิโล", onHandQuantity: 8, reservedQuantity: 4, isActive: true, categoryName: "เส้น" },
    { id: "p3", sku: "ND-003", name: "บะหมี่", unit: "กิโล", onHandQuantity: 1, reservedQuantity: 0, isActive: false, categoryName: "เส้น" },
  ]);
  assert.equal(all.length, 2);
  assert.equal(all[0].availableQuantity, 35);
  assert.equal(all[0].isLowStock, false);
  assert.equal(all[1].availableQuantity, 4);
  assert.equal(all[1].isLowStock, true);

  const lowOnly = buildAgentStockList(
    [
      { id: "p1", sku: "ND-001", name: "เส้นเล็ก", unit: "กิโล", onHandQuantity: 40, reservedQuantity: 5, isActive: true, categoryName: "เส้น" },
      { id: "p2", sku: "ND-002", name: "เส้นใหญ่", unit: "กิโล", onHandQuantity: 8, reservedQuantity: 4, isActive: true, categoryName: "เส้น" },
    ],
    { onlyLowStock: true },
  );
  assert.equal(lowOnly.length, 1);
  assert.equal(lowOnly[0].id, "p2");
});
