import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const supplierId = "11111111-1111-4111-8111-111111111111";
const productId = "22222222-2222-4222-8222-222222222222";

function loadActions({ rpcError = null, denied = false } = {}) {
  const calls = [];
  const invalidated = [];
  const loaded = { exports: {} };
  const source = readFileSync("src/app/(workspace)/settings/suppliers/actions.ts", "utf8");
  const modules = {
    "next/cache": { revalidatePath: (path) => invalidated.push(path) },
    "@/lib/auth/authorization": { requireAppRole: async (role) => {
      assert.equal(role, "admin");
      if (denied) throw new Error("Forbidden");
      return { organizationId: "session-org" };
    } },
    "@/lib/supabase/admin": { getSupabaseAdmin: () => ({ rpc: async (name, args) => {
      calls.push({ name, args }); return { error: rpcError };
    } }) },
  };
  new Function("require", "exports", ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText)((id) => { assert.ok(id in modules); return modules[id]; }, loaded.exports);
  return { ...loaded.exports, calls, invalidated };
}

test("saving supplier products uses session organization and atomic replacement then invalidates receiving screens", async () => {
  const actions = loadActions();
  assert.equal((await actions.saveSupplierProductsAction(supplierId, [productId, productId])).status, "success");
  assert.deepEqual(actions.calls, [{ name: "set_supplier_products", args: {
    p_organization_id: "session-org", p_supplier_id: supplierId, p_product_ids: [productId],
  } }]);
  for (const path of ["/settings/suppliers", "/stock", "/dashboard"]) assert.ok(actions.invalidated.includes(path));
});

test("empty selection intentionally clears links while invalid ids never reach the database", async () => {
  const actions = loadActions();
  assert.equal((await actions.saveSupplierProductsAction(supplierId, [])).status, "success");
  assert.equal((await actions.saveSupplierProductsAction("bad-id", [productId])).status, "error");
  assert.equal((await actions.saveSupplierProductsAction(supplierId, [null])).status, "error");
  assert.equal(actions.calls.length, 1);
});

test("save failures remain errors and non-admin users cannot change links", async () => {
  const actions = loadActions({ rpcError: { message: "Invalid selection" } });
  assert.equal((await actions.saveSupplierProductsAction(supplierId, [productId])).status, "error");
  assert.equal(actions.invalidated.length, 0);
  const unauthorized = loadActions({ denied: true });
  await assert.rejects(unauthorized.saveSupplierProductsAction(supplierId, [productId]), /Forbidden/);
  assert.equal(unauthorized.calls.length, 0);
});
