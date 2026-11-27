import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import React from 'react';
import ts from 'typescript';

function modal({confirm=true,cancelled=false}={}) {
  const states=[];let cursor=0;let calls=0;let closed=0;let refreshed=0;let resolve;
  const loaded={exports:{}};
  new Function('require','exports','window',ts.transpileModule(readFileSync('src/components/settings/stock-receipt-detail-modal.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2020}}).outputText)((id)=>{
    if(id==='react')return {...React,useEffect(){},useId:()=> 'bill',useState(initial){const index=cursor++;if(!(index in states))states[index]=initial;return[states[index],next=>states[index]=typeof next==='function'?next(states[index]):next]},useRef(initial){const index=cursor++;if(!(index in states))states[index]={current:initial};return states[index]}};
    if(id==='@/app/(workspace)/settings/stock/actions')return {cancelStockReceiptAction:()=>{calls++;return new Promise(done=>resolve=done)}};
    if(id==='next/image')return {default:'img'};
    if(id.includes('stock-receipt-document'))return {StockReceiptDocument:'document'};
    if(id.includes('print-button'))return {PackingListPrintButton:'save-image'};
    return createRequire(import.meta.url)(id);
  },loaded.exports,{confirm:()=>confirm});
  function elements(node){return React.isValidElement(node)?[node,...React.Children.toArray(node.props.children).flatMap(elements)]:[]}
  const app={render(){cursor=0;return elements(loaded.exports.StockReceiptDetailModal({detail:{id:'receipt',receiptNumber:'RCV',cancelledAt:cancelled?'2026-11-27':null},onClose:()=>closed++,onEdit(){},onCancelled:()=>refreshed++}))},get calls(){return calls},get closed(){return closed},get refreshed(){return refreshed},finish(result){resolve(result)},cancel(){return app.render().find(n=>n.type==='button'&&n.props.onClick?.name==='handleCancel')}};
  return app;
}

test('cancelled bills cannot be edited or cancelled again; declining confirmation makes no request',async()=>{
  const cancelled=modal({cancelled:true});assert.equal(cancelled.cancel(),undefined);assert.equal(cancelled.render().find(n=>n.type==='button'&&n.props.children?.[1]==='แก้ไขบิล').props.disabled,true);
  const declined=modal({confirm:false});await declined.cancel().props.onClick();assert.equal(declined.calls,0);assert.equal(declined.closed,0);
});

test('pending cancellation blocks double clicks and refreshes history only after success',async()=>{
  const app=modal();const button=app.cancel();const pending=button.props.onClick();await button.props.onClick();assert.equal(app.calls,1);assert.equal(app.cancel().props.disabled,true);
  app.finish({status:'success',message:'done'});await pending;assert.equal(app.closed,1);assert.equal(app.refreshed,1);
});

test('failed cancellation keeps the bill open, shows its error and permits retry',async()=>{
  const app=modal();const pending=app.cancel().props.onClick();app.finish({status:'error',message:'ไม่พบต้นทุนก่อนรับเข้า'});await pending;
  assert.equal(app.closed,0);assert.equal(app.refreshed,0);assert.equal(app.render().find(n=>n.props.role==='alert').props.children,'ไม่พบต้นทุนก่อนรับเข้า');assert.equal(app.cancel().props.disabled,false);
});

test('receipt history excludes cancelled amounts from its total while keeping their audit rows',()=>{
  const loaded={exports:{}};
  new Function('require','exports',ts.transpileModule(readFileSync('src/app/(workspace)/stock/history/stock-history-client.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2020}}).outputText)((id)=>{
    if(id==='react')return {...React,useState:initial=>[typeof initial==='function'?initial():initial,()=>{}],useMemo:fn=>fn()};
    if(id==='next/navigation')return {useRouter:()=>({refresh(){}})};
    if(id==='next/image')return {default:'img'};
    if(id==='@/lib/utils/date')return {fmtDateTH:()=> '27/11/2569'};
    if(id.includes('mobile-search-context'))return {useMobileSearch:()=>({close(){}})};
    if(id.startsWith('@/'))return new Proxy({},{get:()=>()=>null});
    return createRequire(import.meta.url)(id);
  },loaded.exports);
  const common={createdAt:'2026-11-27',receivedAt:'2026-11-27',supplierName:'A',receiptNumber:'RCV',itemCount:1};
  function elements(node){return React.isValidElement(node)?[node,...React.Children.toArray(node.props.children).flatMap(elements)]:[]}
  const nodes=elements(loaded.exports.StockHistoryClient({suppliers:[],history:[{...common,id:'a',totalAmount:100,cancelledAt:null},{...common,id:'b',totalAmount:900,cancelledAt:'2026-11-27'}]}));
  const summary=nodes.find(n=>n.props.className==='mb-6 hidden justify-end sm:flex');
  assert.ok(elements(summary).some(n=>React.Children.toArray(n.props.children)[0]==='100.00'));
  assert.ok(nodes.some(n=>n.props.children==='ยกเลิกแล้ว'));
});
