import assert from "node:assert/strict";
import test from "node:test";
import { buildStockReceiptItems, getReceiptAmounts, isStockReceiptItem } from "../../src/lib/stock/receipt-items.ts";

test("1000 purchased plus 100 free costs 20000 and receives 1100", () => {
  const amounts = getReceiptAmounts(1000, 100, 20);
  assert.equal(amounts.total, 20000);
  assert.equal(amounts.receivedQuantity, 1100);
  assert.equal(amounts.averageCost.toFixed(2), "18.18");
  assert.deepEqual(buildStockReceiptItems([{ id: "p1", unit: "kg" }], {
    p1: { quantity: "1000", bonusQuantity: "100", unitCost: "20" },
  }), [
    { productId: "p1", quantityReceived: 1000, unit: "kg", unitCost: 20, isBonus: false },
    { productId: "p1", quantityReceived: 100, unit: "kg", unitCost: 0, isBonus: true },
  ]);
});

test("no bonus leaves one paid line and fractional quantities round money to satang", () => {
  assert.equal(buildStockReceiptItems([{ id: "p", unit: "kg" }], {
    p: { quantity: "1.5", bonusQuantity: "", unitCost: "8.25" },
  }).length, 1);
  assert.equal(getReceiptAmounts(1.5, 0.5, 8.25).total, 12.38);
  assert.equal(getReceiptAmounts(0.145, 0, 1).total, 0.15);
  assert.equal(getReceiptAmounts(0, 100, 0).averageCost, 0);
  assert.equal(getReceiptAmounts(0, 0, 0).averageCost, 0);
});

test("invalid prices, negative bonus, excess precision and nonexistent products cannot form a receipt", () => {
  for (const args of [[1, -1, 20], [1, 0, NaN], [Infinity, 0, 20], [1, 0, -1], [1.0001, 0, 20]]) {
    assert.throws(() => getReceiptAmounts(...args));
  }
  assert.throws(() => buildStockReceiptItems([], { p: { quantity: "1", bonusQuantity: "0", unitCost: "20" } }));
  const row = { productId: "p", unit: "kg", quantityReceived: 100, unitCost: 0, isBonus: true };
  assert.equal(isStockReceiptItem(row), true);
  for (const change of [{ unitCost: 20 }, { quantityReceived: 0 }, { isBonus: "true" }, { quantityReceived: NaN }]) {
    assert.equal(isStockReceiptItem({ ...row, ...change }), false);
  }
});
