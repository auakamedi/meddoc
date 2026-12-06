const {test}=require('node:test'),assert=require('node:assert/strict'),Module=require('node:module'),fs=require('node:fs'),path=require('node:path');
test('one-time checkout returns embeddable content for new and resumed forms without a hosted-page redirect',async()=>{
 const iyzico=require('../services/iyzico'),filename=path.resolve(__dirname,'../services/one-time-premium.js');
 let captured,initialized;
 const user={id:'00000000-0000-4000-8000-000000000001',first_name:'Ayşe',last_name:'Öztürk',email:'fixture@example.test'};
 const sql=async(text,args)=>{
  if(['BEGIN','COMMIT','ROLLBACK'].includes(text))return{};
  if(text.startsWith('SELECT id,email'))return{rows:[user]};
  if(text.startsWith('SELECT 1 FROM iyzico_memberships'))return{rowCount:0};
  if(text.includes('SELECT p.id,s.value'))return{rows:[{id:'00000000-0000-4000-8000-000000000002',value:'49.99'}]};
  if(text.startsWith('SELECT * FROM iyzico_checkout_orders'))return{rows:initialized?[initialized]:[]};
  if(text.startsWith('INSERT INTO'))return{rowCount:1};
  if(text.startsWith('UPDATE iyzico_checkout_orders SET token')){initialized={id:args[0],user_id:user.id,token:args[1],checkout_form_html:args[2],payment_page_url:args[4],mode:'live',amount:'49.99'};return{rowCount:1};}
  throw Error('Unexpected fixture SQL');
 };
 const m=new Module(filename,module);m.filename=filename;m.paths=Module._nodeModulePaths(path.dirname(filename));const original=m.require.bind(m);
 m.require=id=>id==='../db-v2'?{query:sql,pool:{connect:async()=>({query:sql,release(){}})}}:id==='./iyzico'?{...iyzico,getConfig:()=>({mode:'live',secret:'fixture'}),request:async(config,url,payload)=>{if(url!==iyzico.INIT)return{status:'failure'};captured=payload;return{status:'success',conversationId:payload.conversationId,token:'fixture-token',checkoutFormContent:'<script>/* hosted provider form */</script>',tokenExpireTime:1800,paymentPageUrl:'https://cpp.iyzipay.com/?token=fixture'};}}:id==='./email'?{}:original(id);
 m._compile(fs.readFileSync(filename,'utf8'),filename);
 let result,code=200;const res={set(){return this},status(value){code=value;return this},json(body){result=body;return this},sendStatus(value){code=value;return this}};
 const req={query:{resume:'1'},user:{id:user.id,role:'user'},ip:'127.0.0.1',body:{identityNumber:'11111111111',gsmNumber:'+905350000000',address:'Test adresi',city:'İstanbul'}};
 await m.exports.initialize(req,res);assert.equal(code,200);assert.equal(result.purchase,'one_time');assert.match(result.html,/<script>/);assert.equal(result.paymentPageUrl,undefined);assert.equal(captured.buyer.surname,'Öztürk');
 await m.exports.availability(req,res);assert.equal(code,200);assert.equal(result.enabled,true);assert.equal(result.checkout,undefined);assert.equal(result.paymentConfirmed,false);
});
