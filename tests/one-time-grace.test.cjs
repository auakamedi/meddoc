const {test}=require('node:test');const assert=require('node:assert/strict');
const {accessEnd}=require('../services/premium-access');
test('one-time grace ends at exactly 24 hours and does not extend cancelled or manual access',{skip:process.env.RUN_STATISTICS_DB_TEST!=='true'},async()=>{
 const {pool,closePool}=require('../db-v2');const client=await pool.connect();
 try{
 await client.query('BEGIN');
 await client.query(`CREATE TEMP TABLE subscriptions(id INT,user_id UUID,provider TEXT,provider_subscription_id TEXT,status TEXT,cancelled_at TIMESTAMPTZ,end_date TIMESTAMPTZ) ON COMMIT DROP;
 CREATE TEMP TABLE iyzico_memberships(user_id UUID,reference_code UUID,mode TEXT,access_revoked_at TIMESTAMPTZ,paid_until TIMESTAMPTZ) ON COMMIT DROP;
 INSERT INTO subscriptions VALUES
 (1,NULL,'iyzico_oneoff',NULL,'active',NULL,NOW()-INTERVAL '23 hours 59 minutes'),
 (2,NULL,'iyzico_oneoff',NULL,'active',NULL,NOW()-INTERVAL '24 hours'),
 (3,NULL,'iyzico_oneoff',NULL,'active',NULL,NOW()-INTERVAL '25 hours'),
 (4,NULL,'iyzico_oneoff',NULL,'cancelled',NOW(),NOW()),
 (5,NULL,'admin',NULL,'active',NULL,NOW()-INTERVAL '1 hour'),
 (6,NULL,'iyzico_oneoff',NULL,'expired',NULL,NOW()-INTERVAL '1 hour'),
 (7,NULL,'iyzico_oneoff',NULL,'active',NOW(),NOW()),
 (8,NULL,'iyzico_oneoff',NULL,'active',NULL,NOW()+INTERVAL '3 days');`);
 const {rows}=await client.query(`SELECT s.id,(${accessEnd})>NOW() AND s.status='active' AS premium,
 EXTRACT(EPOCH FROM ((${accessEnd})-s.end_date)) AS allowance FROM subscriptions s ORDER BY s.id`);
 assert.deepEqual(rows.map(row=>row.premium),[true,false,false,false,false,false,false,true]);
 assert.equal(Number(rows[0].allowance),86400);assert.equal(Number(rows[3].allowance),0);
 await client.query(require('fs').readFileSync(require('path').join(__dirname,'../scripts/one-time-renewal-grace.sql'),'utf8'));
 const restored=(await client.query("SELECT id FROM subscriptions WHERE status='active' AND id=6")).rowCount;assert.equal(restored,1);
 assert.equal((await client.query("SELECT status FROM subscriptions WHERE id=4")).rows[0].status,'cancelled');
 await client.query(`UPDATE subscriptions s SET status='expired' WHERE status='active' AND (${accessEnd})<=NOW()`);
 assert.equal((await client.query("SELECT status FROM subscriptions WHERE id=2")).rows[0].status,'expired');
 }finally{await client.query('ROLLBACK');client.release();await closePool();}
});
