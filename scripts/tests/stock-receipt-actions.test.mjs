import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { isStockReceiptItem } from "../../src/lib/stock/receipt-items.ts";

const source = readFileSync(new URL("../../src/app/(workspace)/settings/stock/actions.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });

function loadActions(generateError = null, linkedIds = ["product"], linkError = null, cancelError = null, denyRole = false) {
  const calls = [];
  const uploads = [];
  const filters = [];
  const invalidations = [];
  const updatedTags = [];
  const admin = {
    from(table) {
      assert.equal(table, "supplier_products");
      return { select: () => ({ eq(column, value) {
        filters.push([column, value]);
        if (column === "suppliers.is_active") return Promise.resolve({ data: linkedIds.map((product_id) => ({ product_id })), error: linkError });
        return this;
      } }) };
    },
    async rpc(name, args) {
      calls.push({ name, args });
      if (name === "cancel_inventory_receipt") return { data: null, error: cancelError };
      return name === "generate_receipt_number"
        ? { data: generateError ? null : "RCV26110502", error: generateError }
        : { data: name === "create_inventory_receipt" ? "11111111-1111-4111-8111-111111111111" : null, error: null };
    },
  };
  const bucket = {
    async upload(path, _buffer, options) { uploads.push({ path, options }); return { error: null }; },
    getPublicUrl: (path) => ({ data: { publicUrl: `https://example.test/${path}` } }),
  };
  const modules = {
    "next/cache": { revalidatePath: (path) => invalidations.push(path), revalidateTag() {}, updateTag: (tag) => updatedTags.push(tag) },
    "@/lib/auth/authorization": { requireAppRole: async () => { if (denyRole) throw new Error("forbidden"); return { organizationId: "org", userId: "user" }; } },
    "@/lib/supabase/admin": { getSupabaseAdmin: () => admin },
    "@/lib/supabase/action": { createActionClient: async () => ({ storage: { from: () => bucket } }) },
    "@/lib/stock/admin": {},
    "@/lib/stock/receipt-items": { isStockReceiptItem },
  };
  const loadedModule = { exports: {} };
  new Function("require", "module", "exports", outputText)((name) => {
    assert.ok(name in modules, `Unexpected dependency: ${name}`);
    return modules[name];
  }, loadedModule, loadedModule.exports);
  return { actions: loadedModule.exports, calls, uploads, filters, invalidations, updatedTags };
}

function receiptForm() {
  const form = new FormData();
  form.set("itemsJson", JSON.stringify([{ productId: "product", quantityReceived: 1, unit: "ถุง", unitCost: 10 }]));
  form.set("receivedAt", "2026-11-04T18:00:00Z"); // Nov 5 in Bangkok.
  return form;
}

test("receipt numbering uses the selected Bangkok date and image uploads cannot overwrite an existing bill", async () => {
  const { actions, calls, uploads } = loadActions();
  const form = receiptForm();
  form.set("receiptImage", new File(["image"], "receipt.jpg", { type: "image/jpeg" }));
  const result = await actions.receiveStockAction({}, form);
  assert.equal(result.status, "success");
  assert.equal(result.receiptId, "11111111-1111-4111-8111-111111111111");
  assert.equal(calls[0].args.p_date, "2026-11-05");
  assert.equal(calls[1].args.p_receipt_number, "RCV26110502");
  assert.equal(calls[1].args.p_received_at, "2026-11-04T18:00:00.000Z");
  assert.match(uploads[0].path, /^org\/[0-9a-f-]{36}\.jpg$/);
  assert.equal(uploads[0].options.upsert, false);
});

test("normal and emergency receipts stop when number allocation fails", async () => {
  const { actions, calls, uploads } = loadActions({ message: "Database unavailable" });
  const normal = await actions.receiveStockAction({}, receiptForm());
  const emergency = await actions.bulkReceiveStockAction([{ productId: "product", quantityReceived: 1, unit: "ถุง", unitRatio: 1 }]);
  assert.equal(normal.status, "error");
  assert.equal(emergency.success, false);
  assert.equal(calls.filter(({ name }) => name === "create_inventory_receipt").length, 0);
  assert.equal(uploads.length, 0);
});

test("an invalid receipt date is rejected before allocating a number", async () => {
  const { actions, calls } = loadActions();
  const form = receiptForm();
  form.set("receivedAt", "invalid");
  assert.equal((await actions.receiveStockAction({}, form)).status, "error");
  assert.equal(calls.length, 0);
});

test("receiving rejects unlinked products or a failed link lookup before allocating a number or uploading", async () => {
  for (const [ids, error] of [[[], null], [["product"], { message: "query failed" }]]) {
    const { actions, calls, uploads, filters } = loadActions(null, ids, error);
    const form = receiptForm();
    form.set("supplierId", "supplier");
    assert.equal((await actions.receiveStockAction({}, form)).status, "error");
    assert.equal(calls.length, 0);
    assert.equal(uploads.length, 0);
    assert.deepEqual(filters, [["organization_id", "org"], ["supplier_id", "supplier"], ["suppliers.is_active", true]]);
  }
});

test("receiving accepts a product linked to the selected active supplier", async () => {
  const { actions, calls } = loadActions();
  const form = receiptForm();
  form.set("supplierId", "supplier");
  assert.equal((await actions.receiveStockAction({}, form)).status, "success");
  assert.equal(calls.at(-1).args.p_supplier_id, "supplier");
});

test("paid and bonus rows retain their flags and bonus price cannot be nonzero", async () => {
  const { actions, calls } = loadActions();
  const form = receiptForm();
  const rows = [
    { productId: "product", quantityReceived: 1000, unit: "kg", unitCost: 20, isBonus: false },
    { productId: "product", quantityReceived: 100, unit: "kg", unitCost: 0, isBonus: true },
  ];
  form.set("itemsJson", JSON.stringify(rows));
  assert.equal((await actions.receiveStockAction({}, form)).status, "success");
  assert.deepEqual(calls.at(-1).args.p_items, rows);
  form.set("itemsJson", JSON.stringify([{ ...rows[1], unitCost: 20 }]));
  const count = calls.length;
  assert.equal((await actions.receiveStockAction({}, form)).status, "error");
  assert.equal(calls.length, count);
});

test("editing receipt lines preserves bonus flags and removes a bonus row set to zero", async () => {
  const { actions, calls } = loadActions();
  const form = new FormData();
  form.set("receiptId", "receipt");
  form.set("receivedAt", "2026-11-25");
  for (const [index, isBonus] of [false, true].entries()) {
    form.set(`items[${index}].productId`, "product");
    form.set(`items[${index}].quantityReceived`, isBonus ? "100" : "1000");
    form.set(`items[${index}].unit`, "kg");
    form.set(`items[${index}].unitCost`, isBonus ? "0" : "20");
    form.set(`items[${index}].isBonus`, String(isBonus));
  }
  assert.equal((await actions.updateStockReceiptAction({}, form)).status, "success");
  assert.equal(calls.at(-1).args.p_items[1].isBonus, true);
  form.set("items[1].quantityReceived", "0");
  assert.equal((await actions.updateStockReceiptAction({}, form)).status, "success");
  assert.equal(calls.at(-1).args.p_items.length, 1);
});


test("cancellation uses the session organization and actor and refreshes all stock/cost surfaces", async () => {
  const app = loadActions(); const id = "11111111-1111-4111-8111-111111111111";
  assert.equal((await app.actions.cancelStockReceiptAction(id)).status, "success");
  assert.deepEqual(app.calls, [{ name: "cancel_inventory_receipt", args: { p_organization_id: "org", p_receipt_id: id, p_cancelled_by: "user" } }]);
  for (const path of ["/stock/history", "/stock", "/settings/products", "/dashboard", "/orders/factory-order-sheet"]) assert.ok(app.invalidations.includes(path), path);
});

test("invalid ids, denied roles and failed cancellation never report success or refresh data", async () => {
  const bad = loadActions(); assert.equal((await bad.actions.cancelStockReceiptAction("invalid")).status, "error"); assert.equal(bad.calls.length, 0);
  const denied = loadActions(null, [], null, null, true); await assert.rejects(denied.actions.cancelStockReceiptAction("11111111-1111-4111-8111-111111111111"), /forbidden/); assert.equal(denied.calls.length, 0);
  const failed = loadActions(null, [], null, { message: "ไม่สามารถย้อนต้นทุนได้" });
  assert.deepEqual(await failed.actions.cancelStockReceiptAction("11111111-1111-4111-8111-111111111111"), { status: "error", message: "ไม่สามารถย้อนต้นทุนได้" }); assert.equal(failed.invalidations.length, 0);
});


test("receiving, editing and emergency receiving expire shared product costs for immediate reads", async () => {
  for (const operation of ["receive", "edit", "emergency"]) {
    const app = loadActions();
    if (operation === "receive") {
      const form = receiptForm(); form.set("itemsJson", JSON.stringify([{productId:"product",quantityReceived:500,unit:"kg",unitCost:22,isBonus:false},{productId:"product",quantityReceived:50,unit:"kg",unitCost:0,isBonus:true}]));
      assert.equal((await app.actions.receiveStockAction({},form)).status,"success");
      assert.equal(app.calls.at(-1).args.p_items[0].unitCost,22);
    } else if (operation === "edit") {
      const form=new FormData();form.set("receiptId","receipt");form.set("receivedAt","2026-11-27");
      for(const [key,value] of Object.entries({productId:"product",quantityReceived:"500",unit:"kg",unitCost:"22",isBonus:"false"}))form.set(`items[0].${key}`,value);
      assert.equal((await app.actions.updateStockReceiptAction({},form)).status,"success");
    } else assert.equal((await app.actions.bulkReceiveStockAction([{productId:"product",quantityReceived:1,unit:"kg",unitRatio:1}])).success,true);
    for(const tag of ["settings-org","stock-org","orders-org"])assert.ok(app.updatedTags.includes(tag),`${operation}: ${tag}`);
    for(const path of ["/settings/products","/dashboard/settings/products","/settings/stock","/orders/factory-order-sheet","/dashboard"])assert.ok(app.invalidations.includes(path),`${operation}: ${path}`);
  }
});


test("zero purchased and bonus quantities remove their lines, including an all-zero receipt", async () => {
  const app = loadActions();
  const form = new FormData(); form.set("receiptId", "receipt"); form.set("receivedAt", "2026-11-27");
  for (const [index, isBonus] of [false,true].entries()) {
    for (const [field,value] of Object.entries({productId:"product",quantityReceived:"0",unit:"kg",unitCost:isBonus?"0":"22",isBonus:String(isBonus)})) form.set(`items[${index}].${field}`,value);
  }
  assert.equal((await app.actions.updateStockReceiptAction({},form)).status,"success");
  assert.deepEqual(app.calls.at(-1).args.p_items, []);
  form.set("items[1].quantityReceived","50");
  assert.equal((await app.actions.updateStockReceiptAction({},form)).status,"success");
  assert.deepEqual(app.calls.at(-1).args.p_items,[{productId:"product",quantityReceived:50,unit:"kg",unitCost:0,isBonus:true}]);
});

test("zero rows still validate price and bonus flags; negatives cannot remove lines", async () => {
  for (const change of [{quantityReceived:"-1"},{unitCost:"-1"},{isBonus:"invalid"},{isBonus:"true",unitCost:"22"}]) {
    const app=loadActions();const form=new FormData();form.set("receiptId","receipt");form.set("receivedAt","2026-11-27");
    for(const [key,value] of Object.entries({productId:"product",quantityReceived:"0",unit:"kg",unitCost:"22",isBonus:"false",...change})) form.set(`items[0].${key}`,value);
    assert.equal((await app.actions.updateStockReceiptAction({},form)).status,"error"); assert.equal(app.calls.length,0);
  }
});

test("an already-empty receipt can save metadata without inventing product rows",async()=>{
  const app=loadActions();const form=new FormData();form.set("receiptId","receipt");form.set("receivedAt","2026-11-27");form.set("emptyReceipt","1");
  assert.equal((await app.actions.updateStockReceiptAction({},form)).status,"success");assert.deepEqual(app.calls.at(-1).args.p_items,[]);
});
