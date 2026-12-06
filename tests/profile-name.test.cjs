const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),express=require('express'),jwt=require('jsonwebtoken');
process.env.JWT_SECRET='profile-test-only-secret';
const {config}=require('../config');
test('profile names validate Turkish names, scope updates to the signed-in active account and ignore privileged fields',async()=>{
 const file=path.resolve(__dirname,'../routes/v2/profile.js'),m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));const original=m.require.bind(m);let calls=[],active=true;
 m.require=id=>id==='../../db-v2'?{query:async(sql,args)=>{calls.push({sql,args});return{rows:active?[{id:args[0],first_name:args[1],last_name:args[2]}]:[]}}}:original(id);
 m._compile(fs.readFileSync(file,'utf8'),file);
 const {normalizeName}=m.exports;assert.equal(normalizeName('  Ayşe  Nur  '),'Ayşe Nur');assert.equal(normalizeName('Öztürk'),'Öztürk');assert.equal(normalizeName("O’Connor"),"O’Connor");for(const name of ['',null,'<script>','x'.repeat(101),'123'])assert.equal(normalizeName(name),null);
 const app=express();app.use(express.json());app.use('/api/profile',m.exports);const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 const owner='00000000-0000-4000-8000-000000000001';const token=jwt.sign({id:owner,role:'user'},config.jwtSecret);
 const request=(body,auth=true)=>fetch('http://127.0.0.1:'+server.address().port+'/api/profile',{method:'PUT',headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
 try{
 assert.equal((await request({first_name:'Ayşe',last_name:'Öztürk'},false)).status,401);assert.equal(calls.length,0);
 assert.equal((await request({first_name:'Ayşe',last_name:''})).status,400);assert.equal(calls.length,0);
 const response=await request({first_name:' Ayşe   Nur ',last_name:'Öztürk',id:'other',role:'admin',email:'other@example.test'});assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');assert.deepEqual((await response.json()).user,{id:owner,first_name:'Ayşe Nur',last_name:'Öztürk',name:'Ayşe Nur Öztürk'});
 assert.deepEqual(calls[0].args,[owner,'Ayşe Nur','Öztürk']);assert.match(calls[0].sql,/WHERE id=\$1 AND is_active=true/);assert.doesNotMatch(calls[0].sql,/SET.*role|SET.*email/);
 active=false;assert.equal((await request({first_name:'Ayşe',last_name:'Öztürk'})).status,403);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
