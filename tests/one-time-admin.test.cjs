const {test,mock}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');

test('one-time admin cancellation closes overlapping renewals and restoration uses original paid expiry',
 {skip:process.env.RUN_STATISTICS_DB_TEST!=='true'},async()=>{
 const db=require('../db-v2'),client=await db.pool.connect();let queryMock;
 try {
  await client.query(`CREATE TEMP TABLE subscriptions(id UUID,user_id UUID,provider TEXT,provider_subscription_id TEXT,status TEXT,auto_renew BOOLEAN,cancelled_at TIMESTAMPTZ,end_date TIMESTAMPTZ);
   CREATE TEMP TABLE iyzico_checkout_orders(id UUID,user_id UUID,mode TEXT,completed_at TIMESTAMPTZ,paid_until TIMESTAMPTZ);`);
  const user=randomUUID(),first=randomUUID(),second=randomUUID(),o1=randomUUID(),o2=randomUUID();
  for(const [id,order,days] of [[first,o1,10],[second,o2,40]]) {
   await client.query("INSERT INTO subscriptions VALUES($1,$2,'iyzico_oneoff',$3,'active',false,NULL,NOW()+$4*INTERVAL '1 day')",[id,user,order,days]);
   await client.query("INSERT INTO iyzico_checkout_orders VALUES($1,$2,'live',NOW(),NOW()+$3*INTERVAL '1 day')",[order,user,days]);
  }
  queryMock=mock.method(db,'query',(...a)=>client.query(...a));
  delete require.cache[require.resolve('../services/one-time-admin')];
  const {manageOneTimeAccess}=require('../services/one-time-admin');
  assert.equal((await manageOneTimeAccess(second,'cancel-access')).rowCount,2);
  assert.equal((await client.query("SELECT 1 FROM subscriptions WHERE status='active'")).rowCount,0);
  assert.equal((await manageOneTimeAccess(second,'restore-access')).rowCount,1);
  assert.equal((await client.query("SELECT s.end_date=o.paid_until AS matches FROM subscriptions s JOIN iyzico_checkout_orders o ON o.id::text=s.provider_subscription_id WHERE s.id=$1",[second])).rows[0].matches,true);
  await client.query("UPDATE iyzico_checkout_orders SET paid_until=NOW()-INTERVAL '1 hour' WHERE id=$1",[o1]);
  assert.equal((await manageOneTimeAccess(first,'restore-access')).rowCount,0);
 }finally{queryMock?.mock.restore();client.release();await db.closePool();}
});
