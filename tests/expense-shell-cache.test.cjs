const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const source=readFileSync(require.resolve('../burger-sw.js'),'utf8');

function shell({online,cached}){
 const handlers={},calls=[],writes=[];
 const origin='https://fixture.invalid',scope=origin+'/BOY-Operation-System/';
 vm.runInNewContext(source,{URL,Response,
  self:{location:{origin},registration:{scope},addEventListener:(event,fn)=>{handlers[event]=fn;}},
  fetch:async(request,options)=>{calls.push({request,options});if(!online)throw Error('Offline');return new Response('new form');},
  caches:{open:async()=>({put:async(request,response)=>{writes.push({request,response});}}),
   match:async request=>typeof request==='string'?new Response('burger fallback'):cached?new Response(cached):undefined}
 });
 return{calls,writes,open:async(path,mode='navigate')=>{
  let response,lifetime;
  handlers.fetch({request:{url:new URL(path,scope).href,mode,method:'GET'},
   respondWith:promise=>{response=promise;},waitUntil:promise=>{lifetime=promise;}});
  await lifetime;return response;
 }};
}

test('expense HTML revalidates online even if an older form is cached',async()=>{
 const s=shell({online:true,cached:'old form'});
 assert.equal(await (await s.open('expenses.html?branch=TAWANA&date=2026-11-28')).text(),'new form');
 assert.equal(s.calls[0].options.cache,'no-cache');
 assert.equal(s.writes.length,1);
 assert.match(s.writes[0].request.url,/date=2026-11-28/);
});

test('expense navigation keeps its own offline fallback, not the burger page',async()=>{
 const saved=shell({online:false,cached:'saved expense form'});
 assert.equal(await (await saved.open('expenses.html?branch=BURGER')).text(),'saved expense form');
 const empty=shell({online:false});
 assert.equal((await empty.open('expenses.html?branch=BURGER')).status,503);
 assert.equal(await (await empty.open('burger.html')).text(),'burger fallback');
});

test('household expense navigation revalidates and keeps its own offline fallback',async()=>{
 const path='household-expenses.html?v=20261212-house-reimburse';
 const s=shell({online:true,cached:'old form without reimbursement'});
 assert.equal(await (await s.open(path)).text(),'new form');
 assert.equal(s.calls[0].options.cache,'no-cache');
 assert.equal((await shell({online:false}).open(path)).status,503);
 assert.equal(await (await shell({online:false,cached:'household form'}).open(path)).text(),'household form');
});

test('regular navigation and asset fetches do not use expense-only cache mode',async()=>{
 const s=shell({online:true});
 await s.open('burger.html');await s.open('assets/js/finance-entry.js','cors');
 assert.deepEqual(s.calls.map(x=>x.options),[undefined,undefined]);
});
