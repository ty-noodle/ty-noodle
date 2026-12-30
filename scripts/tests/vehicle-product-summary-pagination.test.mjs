import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import ts from 'typescript';

function harness({size=1201,failPage=null,hiddenProduct=false}={}) {
 const calls=[];
 const orders=Array.from({length:size},(_,i)=>({id:String(i).padStart(5,'0'),customer_id:i%2===0?'c':'other',date:i<600?'2026-11-01':'2026-11-29',customers:{default_vehicle_id:i===size-1?null:'v1',vehicles:{name:'รถ 1'}},delivery_notes:i%2===0?[{vehicle_id:'v2',status:'confirmed',vehicles:{name:'รถ 2'}}]:[],order_items:[{product_id:i===size-1?'late':'regular',quantity_in_base_unit:i===size-1?'17':'1'}]}));
 const tables={products:[{id:'regular',name:'เส้น',sku:'A',unit:'kg',is_active:true,metadata:{}},{id:'late',name:hiddenProduct?'น้ำกระเทียมดอง แม่บัวหลวง':'สินค้าหน้าสุดท้าย',sku:'B',unit:hiddenProduct?'โหล':'kg',is_active:!hiddenProduct,metadata:hiddenProduct?{deleted:true,packing_list_name:'น้ำกระเทียม แม่บัวหลวง'}:{}}],vehicles:[{id:'v1',name:'รถ 1'},{id:'v2',name:'รถ 2'}],product_categories:[],product_category_items:[]};
 const admin={from(table){const call={table,filters:[],sorts:[],range:null};calls.push(call);const q={select(){return q},eq(...args){call.filters.push(['eq',...args]);return q},neq(...args){call.filters.push(['neq',...args]);return q},gte(...args){call.filters.push(['gte',...args]);return q},lte(...args){call.filters.push(['lte',...args]);return q},in(...args){call.filters.push(['in',...args]);return q},order(column){call.sorts.push(column);return q},range(from,to){call.range=[from,to];return q},then(resolve,reject){if(table!=='orders')return Promise.resolve({data:tables[table],error:null}).then(resolve,reject);const page=calls.filter(c=>c.table==='orders').indexOf(call);if(page===failPage)return Promise.resolve({data:null,error:{message:'page failed'}}).then(resolve,reject);const start=call.filters.find(f=>f[0]==='gte')[2];const end=call.filters.find(f=>f[0]==='lte')[2];const customerIds=call.filters.find(f=>f[0]==='in')?.[2];const selected=orders.filter(o=>o.date>=start&&o.date<=end&&(!customerIds||customerIds.includes(o.customer_id)));const[from,to]=call.range??[0,999];return Promise.resolve({data:selected.slice(from,Math.min(to+1,from+1000)),error:null}).then(resolve,reject)}};return q}};
 const loaded={exports:{}};
 new Function('require','exports',ts.transpileModule(readFileSync('src/lib/orders/vehicle-product-summary.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText)(id=>{if(id==='server-only')return{};if(id==='@/lib/supabase/admin')return{getSupabaseAdmin:()=>admin};if(id==='@/lib/products/sort-by-category')return{sortProductsByCategory:p=>p};return createRequire(import.meta.url)(id)},loaded.exports);
 return {calls,load:(start='2026-11-01',end='2026-11-30',customerIds)=>loaded.exports.getVehicleProductSummaryData('org',start,end,customerIds)};
}

test('monthly summary includes orders beyond the API 1000 row cap and products on the final page',async()=>{
 const app=harness();const data=await app.load();const regular=data.products.findIndex(p=>p.id==='regular');const late=data.products.findIndex(p=>p.id==='late');
 assert.ok(late>=0,'Product only present beyond row 1000 must be retained');
 assert.equal(data.qty[regular].reduce((s,x)=>s+x,0),1200);assert.equal(data.qty[late].reduce((s,x)=>s+x,0),17);
 const pages=app.calls.filter(c=>c.table==='orders');assert.deepEqual(pages.map(p=>p.range),[[0,499],[500,999],[1000,1499]]);
 for(const page of pages){assert.deepEqual(page.sorts,['order_date','id']);assert.deepEqual(page.filters,[['eq','organization_id','org'],['neq','status','cancelled'],['gte','order_date','2026-11-01'],['lte','order_date','2026-11-30']]);}
});

test('monthly quantities equal the sum of separate date ranges for each product and vehicle',async()=>{
 const monthly=await harness().load();const days=await Promise.all([harness().load('2026-11-01','2026-11-01'),harness().load('2026-11-29','2026-11-29')]);
 for(let p=0;p<monthly.products.length;p++)for(let v=0;v<monthly.vehicles.length;v++){
  const expected=days.reduce((sum,d)=>{const pi=d.products.findIndex(x=>x.id===monthly.products[p].id);const vi=d.vehicles.findIndex(x=>x.id===monthly.vehicles[v].id);return sum+(pi<0||vi<0?0:d.qty[pi][vi]);},0);
  assert.equal(monthly.qty[p][v],expected);
 }
});

test('a later page failure aborts the sheet instead of displaying incomplete totals',async()=>{
 await assert.rejects(harness({failPage:1}).load(),/page failed/);
});

test('selected customers constrain every summary page and an empty selection never prints everyone',async()=>{
 const app=harness();const data=await app.load('2026-11-01','2026-11-30',['c']);
 assert.equal(data.qty.flat().reduce((sum,n)=>sum+n,0),617);
 for(const call of app.calls.filter(c=>c.table==='orders'))assert.deepEqual(call.filters.find(f=>f[0]==='in'),['in','customer_id',['c']]);
 assert.deepEqual((await harness().load('2026-11-01','2026-11-30',[])).products,[]);
});

test('historical ordered products remain in the vehicle summary after being hidden or deactivated',async()=>{
 const app=harness({size:1,hiddenProduct:true});const data=await app.load();
 const index=data.products.findIndex(p=>p.id==='late');
 assert.ok(index>=0,'An ordered product marked deleted must not disappear');
 assert.equal(data.products[index].name,'น้ำกระเทียม แม่บัวหลวง');
 assert.equal(data.products[index].unit,'โหล');
 assert.equal(data.qty[index].reduce((sum,n)=>sum+n,0),17);
 assert.ok(!app.calls.find(c=>c.table==='products').filters.some(f=>f[1]==='is_active'),'Product lookup must include inactive historical items');
});

test('exactly full pages request the next page and an empty range returns no products',async()=>{
 const app=harness({size:1000});const data=await app.load();assert.equal(data.qty.flat().reduce((s,x)=>s+x,0),1016);assert.deepEqual(app.calls.filter(c=>c.table==='orders').map(c=>c.range),[[0,499],[500,999],[1000,1499]]);
 const empty=await harness().load('2026-12-01','2026-12-31');assert.deepEqual(empty.products,[]);assert.deepEqual(empty.qty,[]);
});
