const {test}=require('node:test'),assert=require('node:assert/strict');
const Module=require('node:module'),path=require('node:path'),fs=require('node:fs');
function load(file,mocks){const name=path.resolve(__dirname,'../services/'+file);const m=new Module(name,module);m.filename=name;m.paths=Module._nodeModulePaths(path.dirname(name));const original=m.require.bind(m);m.require=id=>mocks[id]||original(id);m._compile(fs.readFileSync(name,'utf8'),name);return m.exports;}

test('missed callbacks are reconciled through provider retrieval; one failure does not stop other orders',async()=>{
 const checked=[],updated=[],locks=[];
 const sql=async(text,args)=>{
  if(text.includes('SELECT * FROM iyzico_checkout_orders'))return {rows:[{id:'first'},{id:'second'}]};
  if(text.includes('SELECT * FROM iyzico_memberships'))return {rows:[{id:'recurring'}]};
  if(text.startsWith('UPDATE')){updated.push(args[0]);return{};}
  throw Error('Unexpected SQL');
 };
 const client={query:async text=>{locks.push(text);return {rows:[{locked:true}]}},release(){}};
 const service=load('payment-reconciliation.js',{'../db-v2':{query:sql,pool:{connect:async()=>client}},'./iyzico':{getConfig:()=>({mode:'live'})},'./one-time-premium':{settle:async(c,r)=>{checked.push(r.id);if(r.id==='first')throw Error('temporary')}},'../routes/v2/payment':{settle:async(c,r)=>checked.push(r.id)}});
 assert.deepEqual(await service.reconcilePayments(),{checked:2,failed:1});
 assert.deepEqual(checked,['first','second','recurring']);assert.deepEqual(updated,checked);
 assert.ok(locks.some(x=>x.includes('pg_advisory_unlock')));
});

test('failed receipt remains unsent for retry and is marked sent only after SMTP acceptance',async()=>{
 let sent=false,fail=true,attempts=0;
 const row={id:'receipt',email:'fixture@example.test',amount:'49.99',reference:'ref',created_at:new Date()};
 const client={query:async(text)=>{
  if(text.includes('pg_try_advisory_lock'))return{rows:[{locked:true}]};
  if(text.includes('SELECT r.*'))return{rows:sent?[]:[row]};
  if(text.includes('attempts=attempts+1'))attempts++;
  if(text.includes('SET sent_at=NOW()'))sent=true;
  return{};
 },release(){}};
 const service=load('payment-receipts.js',{'../db-v2':{pool:{connect:async()=>client}},'./email':{hasMailConfig:()=>true,sendPaymentReceipt:async()=>{if(fail)throw Error('SMTP unavailable')}}});
 assert.deepEqual(await service.flushPaymentReceipts(),{sent:0,failed:1});assert.equal(sent,false);
 fail=false;assert.deepEqual(await service.flushPaymentReceipts(),{sent:1,failed:0});assert.equal(attempts,2);
 assert.deepEqual(await service.flushPaymentReceipts(),{sent:0,failed:0});
});

test('recurring cancellation is recorded locally only after provider confirmation',async()=>{
 let confirmed=false,writes=0;
 const row={id:'id',reference_code:'reference',mode:'live'};
 const sql=async text=>{
  if(text.startsWith('SELECT * FROM iyzico_memberships'))return{rows:[row]};
  if(text.startsWith('UPDATE'))writes++;
  return{};
 };
 const service=load('../routes/v2/payment.js',{'../../db-v2':{query:sql,pool:{connect:async()=>({query:sql,release(){}})}},'../../services/iyzico':{getConfig:()=>({mode:'live'}),request:async(c,url)=>url.endsWith('/cancel')?{status:confirmed?'success':'failure'}:{status:'success',data:{referenceCode:'reference',subscriptionStatus:'ACTIVE'}}}});
 await assert.rejects(service.cancelMembership('user','reference','live'),/Cancellation not confirmed/);
 assert.equal(writes,0);
 confirmed=true;assert.equal(await service.cancelMembership('user','reference','live'),true);assert.equal(writes,2);
});
