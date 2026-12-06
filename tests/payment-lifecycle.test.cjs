const {test,mock}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');

test('recurring sync grants only confirmed periods, deduplicates renewals and preserves admin revocation',
 {skip:process.env.RUN_STATISTICS_DB_TEST!=='true'},async()=>{
 const db=require('../db-v2'),client=await db.pool.connect(),iyzico=require('../services/iyzico');
 const mail=require('../config').config.mail,host=mail.host;mail.host='';let connect,request;
 try {
  await client.query(`CREATE TEMP TABLE iyzico_memberships(id UUID PRIMARY KEY,user_id UUID,plan_id UUID,pricing_code UUID,amount NUMERIC,mode TEXT,reference_code UUID,customer_code UUID,provider_status TEXT,paid_until TIMESTAMPTZ,paid_since TIMESTAMPTZ,closed_at TIMESTAMPTZ,access_revoked_at TIMESTAMPTZ,checkout_form_html TEXT);
   CREATE TEMP TABLE iyzico_membership_orders(reference_code UUID PRIMARY KEY,membership_id UUID);
   CREATE TEMP TABLE payment_receipts(user_id UUID,provider TEXT,reference TEXT,amount NUMERIC,UNIQUE(provider,reference));
 CREATE TEMP TABLE payments(user_id UUID,iyzi_payment_id TEXT,paid_price NUMERIC,currency TEXT,status TEXT,provider TEXT,provider_order_id TEXT,provider_subscription_id TEXT,paid_at TIMESTAMPTZ);
   CREATE TEMP TABLE subscriptions(id UUID DEFAULT gen_random_uuid(),user_id UUID,plan TEXT,status TEXT,start_date TIMESTAMPTZ,end_date TIMESTAMPTZ,auto_renew BOOLEAN,provider TEXT,provider_subscription_id TEXT,cancelled_at TIMESTAMPTZ);
   CREATE TEMP TABLE user_subscriptions(user_id UUID,plan_id UUID,status TEXT,starts_at TIMESTAMPTZ,expires_at TIMESTAMPTZ,payment_provider_id TEXT);`);
  const m={id:randomUUID(),user_id:randomUUID(),plan_id:randomUUID(),pricing_code:randomUUID(),reference_code:randomUUID(),customer_code:randomUUID(),amount:'49.99'};
  await client.query("INSERT INTO iyzico_memberships(id,user_id,plan_id,pricing_code,reference_code,customer_code,amount,mode) VALUES($1,$2,$3,$4,$5,$6,$7,'live')",[m.id,m.user_id,m.plan_id,m.pricing_code,m.reference_code,m.customer_code,m.amount]);
  connect=mock.method(db.pool,'connect',async()=>({query:(...a)=>client.query(...a),release(){}}));
  const now=Date.now(),month=30*86400000;
  const period=(start,end,status='SUCCESS')=>({referenceCode:randomUUID(),orderStatus:status,currencyCode:'TRY',price:'49.99',startPeriod:start,endPeriod:end,paymentAttempts:[{paymentStatus:status,paymentId:'1001',createdDate:now}]});
  let detail={referenceCode:m.reference_code,customerReferenceCode:m.customer_code,pricingPlanReferenceCode:m.pricing_code,subscriptionStatus:'ACTIVE',orders:[period(now,now+month)]};
  request=mock.method(iyzico,'request',async()=>({status:'success',data:detail}));
  const {settle}=require('../routes/v2/payment');const config={mode:'live'};
  let row=await settle(config,m);assert.equal(row.paid_until.getTime(),now+month);
  await settle(config,row);assert.equal((await client.query('SELECT * FROM payments')).rowCount,1);
  detail.orders.push(period(now+month,now+2*month,'FAILED'));row=await settle(config,row);
  assert.equal(row.paid_until.getTime(),now+month);assert.equal((await client.query('SELECT * FROM payments')).rowCount,1);
  detail.orders[1].orderStatus='SUCCESS';detail.orders[1].paymentAttempts[0].paymentStatus='SUCCESS';row=await settle(config,row);
  assert.equal(row.paid_until.getTime(),now+2*month);assert.equal((await client.query('SELECT * FROM payments')).rowCount,2);
  assert.equal((await client.query('SELECT * FROM subscriptions')).rowCount,1);
  detail.subscriptionStatus='CANCELED';row=await settle(config,row);
  assert.ok(row.closed_at);assert.equal((await client.query('SELECT auto_renew FROM subscriptions')).rows[0].auto_renew,false);
  await client.query("UPDATE iyzico_memberships SET access_revoked_at=NOW() WHERE id=$1",[m.id]);
  await client.query("UPDATE subscriptions SET status='cancelled',end_date=NOW()");
  detail.subscriptionStatus='ACTIVE';await settle(config,row);
  assert.equal((await client.query('SELECT status FROM subscriptions')).rows[0].status,'cancelled');
  await assert.rejects(settle(config,{...m,customer_code:randomUUID()}),/mismatch/);
 } finally {mail.host=host;request?.mock.restore();connect?.mock.restore();client.release();await db.closePool();}
});

