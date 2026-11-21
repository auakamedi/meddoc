const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),bcrypt=require('bcryptjs');
test('public login works for members and admins without the admin gate while passwords and suspension remain enforced',async()=>{
 const user={id:'fixture',email:'fixture@example.test',role:'admin',is_active:true,password_hash:await bcrypt.hash('fixture-password',4)};
 let recovery=0;
 const file=path.resolve(__dirname,'../routes/v2/compat.js'),m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));const original=m.require.bind(m);
 m.require=id=>id==='../../db-v2'?{query:async sql=>({rows:sql.startsWith('SELECT * FROM users')?[user]:[]})}:id==='../../config'?{config:{jwtSecret:'fixture-secret'}}:id==='../../services/admin-access'?{hasGate:()=>false,requireGate:()=>{throw Error('Public login must not require admin gate')},recoverAdmin:()=>{recovery++;throw Error('Recovery requires admin gate')},clearFailedPasswords:async()=>{},failedPassword:async()=>{}}:id==='../../services/admin-security'?{writeAdminAuditLog:async()=>{}}:id.startsWith('../../services/')&&!['../../services/question-blocks','../../services/question-media','../../services/question-presentation'].includes(id)?{}:original(id);
 m._compile(fs.readFileSync(file,'utf8'),file);
 const handler=m.exports.stack.find(layer=>layer.route?.path==='/login').route.stack[0].handle;
 async function login(password){let code=200,body;await handler({body:{email:user.email,password}},{status(value){code=value;return this},json(value){body=value;return this}});return{code,body}}
 assert.equal((await login('fixture-password')).code,200);
 assert.ok((await login('fixture-password')).body.token);
 assert.equal((await login('wrong')).code,401);
 assert.equal(recovery,0);
 user.role='user';assert.equal((await login('fixture-password')).code,200);
 user.is_active=false;assert.equal((await login('fixture-password')).body.code,'ACCOUNT_SUSPENDED');
});
