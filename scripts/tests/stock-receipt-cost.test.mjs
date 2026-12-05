import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import ts from 'typescript';

function harness(receipts, failPage = -1) {
  const calls = [];
  const products = [{id:'p',sku:'A',name:'สินค้า',cost_price:20,stock_quantity:550,reserved_quantity:0,unit:'kg',is_active:true,product_category_items:[]}];
  const admin = {from(table) {
    const call = {table, filters:[], sorts:[]}; calls.push(call);
    const q = {select(){return q},eq(...x){call.filters.push(['eq',...x]);return q},is(...x){call.filters.push(['is',...x]);return q},order(...x){call.sorts.push(x);return q},range(a,b){call.range=[a,b];return q},then(resolve,reject){
      let data = table === 'products' ? products : [];
      if(table === 'inventory_receipts') data = receipts.filter(r=>!r.cancelled_at).slice(call.range[0],call.range[1]+1);
      const error = table === 'inventory_receipts' && call.range[0]/500 === failPage ? {message:'receipt page failed'} : null;
      return Promise.resolve({data,error}).then(resolve,reject);
    }}; return q;
  }};
  const loaded={exports:{}};
  new Function('require','exports',ts.transpileModule(readFileSync('src/lib/stock/admin.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2023}}).outputText)(id=>{
    if(id==='server-only')return {};
    if(id==='react')return {cache:fn=>fn};
    if(id==='@/lib/supabase/admin')return {getSupabaseAdmin:()=>admin};
    if(id==='@/lib/products/sale-unit-cost')return {normalizeSaleUnitCostMode:x=>x,getEffectiveSaleUnitCost:()=>20};
    if(id==='@/lib/stock/receipt-items')return {};
    return createRequire(import.meta.url)(id);
  },loaded.exports);
  return {calls,load:(include=true)=>loaded.exports.getStockDashboardData('org',0,0,include)};
}
const receipt=(items,extra={})=>({supplier_name:'โรงงาน',cancelled_at:null,inventory_receipt_items:items,...extra});
const item=(unit_cost=22,extra={})=>({product_id:'p',quantity_received:500,unit:'kg',unit_cost,is_bonus:false,...extra});

test('stock price and value use raw receipt price while master cost stays unchanged',async()=>{
  const app=harness([receipt([item(22),item(0,{is_bonus:true,quantity_received:50})])]);
  const result=await app.load();
  assert.equal(result.products[0].stockUnitCost,22);
  assert.equal(result.products[0].costPrice,20);
  assert.equal(result.totalOnHandValue,12100);
  const call=app.calls.find(c=>c.table==='inventory_receipts');
  assert.deepEqual(call.filters,[['eq','organization_id','org'],['is','cancelled_at',null]]);
  assert.deepEqual(call.sorts.map(x=>x[0]),['received_at','created_at','id']);
});
test('cancelled, bonus-only, removed items and emergency receipts do not replace purchase price',async()=>{
  const app=harness([receipt([item(99)],{cancelled_at:'date'}),receipt([item(0,{is_bonus:true})]),receipt([]),receipt([item(0)],{supplier_name:'ดึงข้อมูลสต็อกฉุกเฉิน'}),receipt([item(22)])]);
  assert.equal((await app.load()).products[0].stockUnitCost,22);
});
test('a genuine zero purchase price is retained and missing or incompatible units stay unknown',async()=>{
  assert.equal((await harness([receipt([item(0)])]).load()).products[0].stockUnitCost,0);
  for(const receipts of [[],[receipt([item(220,{unit:'pack'})]),receipt([item(22)])]]) {
    const data=await harness(receipts).load();
    assert.equal(data.products[0].stockUnitCost,null);
    assert.equal(data.totalOnHandValue,0);
  }
});
test('receipt lookup reaches beyond 1000 rows and fails closed on a later page error',async()=>{
  const receipts=[...Array.from({length:1000},()=>receipt([])),receipt([item(22)])];
  const app=harness(receipts);
  assert.equal((await app.load()).products[0].stockUnitCost,22);
  assert.deepEqual(app.calls.filter(c=>c.table==='inventory_receipts').map(c=>c.range),[[0,499],[500,999],[1000,1499]]);
  const failed=await harness(receipts,1).load();
  assert.ok(failed.setupHint);
  assert.deepEqual(failed.products,[]);
});
test('other consumers keep master costs without fetching receipt history',async()=>{
  const app=harness([receipt([item(22)])]);const data=await app.load(false);
  assert.equal(data.products[0].costPrice,20);
  assert.equal(data.totalOnHandValue,11000);
  assert.ok(!app.calls.some(c=>c.table==='inventory_receipts'));
});
