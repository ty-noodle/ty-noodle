import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import React from 'react';
import ts from 'typescript';

function harness({result={orderNumber:'ORD-1'},deferCounts=false}={}) {
  const slots=[];const effects=[];const queued=[];const transitions=[];const timers=[];const reads=[];
  let cursor=0;
  const hooks={...React,useMemo:fn=>fn(),useCallback:fn=>fn,useRef(initial){const i=cursor++;return slots[i]??=( {current:initial} );},useState(initial){const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return[slots[i],v=>{slots[i]=typeof v==='function'?v(slots[i]):v}];},useTransition:()=>[false,fn=>transitions.push(Promise.resolve(fn()))],useEffect(fn,deps){const i=cursor++;if(!effects[i]||deps.some((v,j)=>!Object.is(v,effects[i].deps[j]))){effects[i]?.cleanup?.();effects[i]={deps};queued.push(()=>{effects[i].cleanup=fn()});}}};
  const require=createRequire(import.meta.url);
  function load(path,fixture=false){const loaded={exports:{}};let source=readFileSync(path,'utf8');
    if(fixture)source=source.replace('useState("");\n  const [orderDate','useState("c");\n  const [orderDate').replace('useState<CartItem[]>([])','useState<CartItem[]>([{productId:"p",productName:"สินค้า",quantity:1,minOrderQty:1,stepOrderQty:null,unitPrice:25,saleUnitBaseQty:1,saleUnitId:null,saleUnitLabel:"kg"}])');
    new Function('require','exports','setTimeout','clearTimeout','window',ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2020}}).outputText)(id=>{
      if(id==='react')return {...hooks,default:React};
      if(id==='next/navigation')return{useRouter:()=>({refresh(){}})};
      if(id==='@/app/(workspace)/orders/incoming/actions')return {createManualOrderAction:async()=>result,fetchCustomerOrderCountsForDateAction:date=>new Promise(resolve=>{reads.push({date,resolve});if(!deferCounts)resolve({});})};
      if(id.startsWith('@/lib/'))return load('src/'+id.slice(2)+'.ts');
      if(id==='react/jsx-runtime')return require(id);
      return new Proxy({},{get:(_,key)=>key});
    },loaded.exports,fn=>timers.push(fn),()=>{},{dispatchEvent(){}});return loaded.exports;
  }
  const {CreateOrderModal}=load('src/components/orders/create-order-modal.tsx',true);
  const props={open:true,hideTrigger:true,today:'2026-12-12',customers:[{id:'c',name:'ร้านทดสอบ',code:'C'}],products:[]};
  function render(){cursor=0;const nodes=[];function walk(n){if(n==null||typeof n==='boolean')return;if(Array.isArray(n))return n.forEach(walk);nodes.push(n);if(n.props)walk(n.props.children);}walk(CreateOrderModal(props));return nodes;}
  return {reads,render,async effects(){while(queued.length)queued.shift()();await Promise.resolve();},async save(){const button=render().find(n=>n.type==='button'&&n.props.onClick?.name==='handleSubmit');assert.ok(button);button.props.onClick();await Promise.all(transitions.splice(0));},text(){return render().filter(n=>typeof n==='string'||typeof n==='number').join(' ');},reset(){timers.at(-1)();},openPicker(){render().find(n=>n.type==='button'&&n.props.onClick?.toString().includes('setCustomerPickerOpen(true)')).props.onClick();},setDate(date){render().find(n=>n.props?.name==='orderDate').props.onChange(date);}};
}

test('a successful save immediately marks the selected customer without closing the modal',async()=>{
  const app=harness();app.render();await app.effects();assert.doesNotMatch(app.text(),/สั่งแล้ววันนี้/);
  await app.save();assert.match(app.text(),/สั่งแล้ววันนี้/);
  await app.effects();assert.equal(app.reads.length,2,'successful save must reload authoritative counts');
});
test('failed saves do not mark the shop or trigger a status reload',async()=>{
  const app=harness({result:{error:'save failed'}});app.render();await app.effects();await app.save();await app.effects();
  assert.doesNotMatch(app.text(),/สั่งแล้ววันนี้/);assert.equal(app.reads.length,1);
});
test('an older count response cannot erase a successfully saved status',async()=>{
  const app=harness({deferCounts:true});app.render();await app.effects();await app.save();
  app.reads[0].resolve({});await Promise.resolve();assert.match(app.text(),/สั่งแล้ววันนี้/);
  await app.effects();app.reads[1].resolve({c:3});await Promise.resolve();assert.match(app.text(),/สั่งแล้ววันนี้\s+3/);
});

test('the shop remains marked in the picker after the success overlay resets the form',async()=>{
  const app=harness({deferCounts:true});app.render();await app.effects();await app.save();
  app.render();await app.effects();app.reads[1].resolve({c:1});await Promise.resolve();
  app.reset();app.openPicker();assert.match(app.text(),/ร้านทดสอบ[\s\S]*สั่งแล้ววันนี้/);
});

test('saving an order for the previous date does not mark the newly selected date',async()=>{
  let finishSave;const result=new Promise(resolve=>{finishSave=resolve});
  const app=harness({result,deferCounts:true});app.render();await app.effects();
  const saving=app.save();app.setDate('2026-12-13');app.render();await app.effects();
  finishSave({orderNumber:'ORD-1'});await saving;
  assert.doesNotMatch(app.text(),/สั่งแล้ววันนี้/);
  app.render();await app.effects();assert.equal(app.reads.at(-1).date,'2026-12-13');
});

