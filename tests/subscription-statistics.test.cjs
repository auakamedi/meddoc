const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pool, closePool } = require('../db-v2');
const { getSubscriptionStatistics, getPaymentLedger } = require('../services/subscription-statistics');

test('subscription statistics deduplicate payments and use actual Istanbul payment months',
    { skip: process.env.RUN_STATISTICS_DB_TEST !== 'true' }, async () => {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(`
                CREATE TEMP TABLE users(id UUID, is_active BOOLEAN, first_name TEXT, last_name TEXT, email TEXT) ON COMMIT DROP;
                CREATE TEMP TABLE iyzico_memberships(user_id UUID, reference_code UUID, mode TEXT,
                    paid_until TIMESTAMPTZ, access_revoked_at TIMESTAMPTZ, closed_at TIMESTAMPTZ, provider_status TEXT, paid_since TIMESTAMPTZ) ON COMMIT DROP;
                CREATE TEMP TABLE iyzico_checkout_orders(id UUID,user_id UUID,mode TEXT,completed_at TIMESTAMPTZ) ON COMMIT DROP;
                CREATE TEMP TABLE payments(id UUID DEFAULT gen_random_uuid(), user_id UUID, provider_order_id TEXT,
                    provider_subscription_id TEXT, paid_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW(),
                    paid_price TEXT, provider TEXT DEFAULT 'iyzico', currency TEXT DEFAULT 'TRY', status TEXT DEFAULT 'SUCCESS') ON COMMIT DROP;
                CREATE TEMP TABLE subscriptions(user_id UUID, provider TEXT, provider_subscription_id TEXT,
                    end_date TIMESTAMPTZ, status TEXT, start_date TIMESTAMPTZ, cancelled_at TIMESTAMPTZ) ON COMMIT DROP;
                CREATE TEMP TABLE user_subscriptions(user_id UUID, payment_provider_id TEXT, expires_at TIMESTAMPTZ, status TEXT) ON COMMIT DROP;
                INSERT INTO users SELECT ('00000000-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid, i<>3,'Test','User','test@example.test' FROM generate_series(1,7) i;
                INSERT INTO iyzico_memberships(user_id,reference_code,mode,paid_until,access_revoked_at,closed_at,provider_status)
                    SELECT id,id,CASE WHEN id::text LIKE '%000004' THEN 'sandbox' ELSE 'live' END,
                        CASE WHEN id::text LIKE '%000002' THEN NOW()-INTERVAL '1 day' ELSE NOW()+INTERVAL '10 days' END,
                        CASE WHEN id::text LIKE '%000006' THEN NOW() ELSE NULL END,NULL,
                        CASE WHEN id::text LIKE '%000002' THEN 'UNPAID' ELSE 'ACTIVE' END
                    FROM users WHERE id::text NOT LIKE '%000005' AND id::text NOT LIKE '%000007';
                INSERT INTO iyzico_memberships(user_id,reference_code,mode,paid_until,access_revoked_at,closed_at,provider_status) SELECT id,gen_random_uuid(),'live',NOW()+INTERVAL '1 day',NULL,NOW(),'CANCELED'
                    FROM users WHERE id::text LIKE '%000001';
                INSERT INTO subscriptions(user_id,provider,provider_subscription_id,end_date,status) SELECT id,'admin',NULL,NOW()+INTERVAL '10 days','active' FROM users WHERE id::text LIKE '%000005';
                INSERT INTO subscriptions SELECT * FROM subscriptions;
                INSERT INTO user_subscriptions SELECT user_id,NULL,end_date,status FROM subscriptions;
                UPDATE iyzico_memberships SET paid_since=NOW()-INTERVAL '10 days';
                UPDATE subscriptions SET start_date=NOW()-INTERVAL '10 days';
                INSERT INTO payments(user_id,provider_order_id,provider_subscription_id,paid_at,paid_price)
                    SELECT id,'this-'||id,id::text,NOW(),'50' FROM users WHERE id::text LIKE '%000001';
                INSERT INTO payments(user_id,provider_order_id,provider_subscription_id,paid_at,paid_price)
                    SELECT user_id,provider_order_id,provider_subscription_id,paid_at,paid_price FROM payments;
                INSERT INTO payments(user_id,provider_order_id,provider_subscription_id,paid_at,paid_price)
                    SELECT id,'this-'||id,id::text,NOW(),'75' FROM users WHERE id::text LIKE '%000002';
                INSERT INTO payments(user_id,provider_order_id,provider_subscription_id,paid_at,paid_price)
                    SELECT id,'this-'||id,id::text,NOW(),'25' FROM users WHERE id::text LIKE '%000003';
                INSERT INTO payments(user_id,provider_order_id,provider_subscription_id,paid_at,paid_price)
                    SELECT id,'sandbox-'||id,id::text,NOW(),'1000' FROM users WHERE id::text LIKE '%000004';
                INSERT INTO payments(user_id,provider_order_id,provider_subscription_id,paid_at,paid_price)
                    SELECT id,'previous-'||id,id::text,
                        (date_trunc('month',NOW() AT TIME ZONE 'Europe/Istanbul') AT TIME ZONE 'Europe/Istanbul')-INTERVAL '1 millisecond','100'
                    FROM users WHERE id::text LIKE '%000001';
                INSERT INTO payments(user_id,provider_order_id,provider_subscription_id,paid_price)
                    SELECT id,'undated-'||id,id::text,'20' FROM users WHERE id::text LIKE '%000001';
                INSERT INTO payments(user_id,provider_order_id,provider_subscription_id,paid_at,paid_price,status)
                    SELECT id,'failed-'||id,id::text,NOW(),'999','FAILURE' FROM users WHERE id::text LIKE '%000002';
            `);
            await client.query(`INSERT INTO iyzico_checkout_orders SELECT id,id,'live',NOW() FROM users WHERE id::text LIKE '%000007';
                INSERT INTO subscriptions(user_id,provider,provider_subscription_id,start_date,end_date,status)
                  SELECT id,'iyzico_oneoff',id::text,NOW(),NOW()+INTERVAL '1 month','active' FROM users WHERE id::text LIKE '%000007';
                INSERT INTO payments(user_id,provider_order_id,provider_subscription_id,paid_at,paid_price,provider)
                  SELECT id,'single-'||id,id::text,NOW(),'25','iyzico_oneoff' FROM users WHERE id::text LIKE '%000007';`);
            const result = await getSubscriptionStatistics((...args) => client.query(...args));
            assert.equal(result.months.length, 12);
            const current = result.months.at(-1);
            assert.equal(current.revenue, 175);
            assert.equal(current.ended_paid, 1);
            assert.equal(current.ended_users, 1);
            assert.equal(current.admin_revocations, 1);
            assert.equal(current.renewal_stops, 1);
            const ledger = await getPaymentLedger(current.month,(...args) => client.query(...args));
            assert.equal(ledger.length,4);
            assert.equal(ledger.reduce((sum,row)=>sum+row.amount,0),current.revenue);
            await assert.rejects(getPaymentLedger('2026-13'), /Geçerli/);
            assert.equal(current.payments, 4);
            assert.equal(current.paying_users, 4);
            assert.equal(current.new_payers, 3);
            assert.equal(current.renewal_payments, 1);
            assert.equal(current.subscriber_change, 3);
            assert.equal(current.revenue_change, 75);
            assert.equal(result.months.at(-2).revenue, 100);
            assert.equal(result.summary.active_paid, 3);
            assert.equal(result.summary.active_manual, 1);
            assert.equal(result.summary.active_premium, 4);
            assert.equal(result.summary.in_grace, 1);
            assert.equal(result.summary.one_time, 1);
            assert.equal(result.summary.expiring_soon, 0);
            assert.equal(result.summary.unpaid_memberships, 1);
            assert.equal(result.summary.undated_payments, 1);
            await client.query("UPDATE subscriptions SET end_date=NOW()-INTERVAL '23 hours' WHERE provider='iyzico_oneoff'");
            const graceStats=await getSubscriptionStatistics((...args)=>client.query(...args));
            assert.equal(graceStats.summary.one_time,1);assert.equal(graceStats.summary.in_grace,2);
            await client.query("UPDATE subscriptions SET end_date=NOW()-INTERVAL '25 hours' WHERE provider='iyzico_oneoff'");
            const expiredStats=await getSubscriptionStatistics((...args)=>client.query(...args));
            assert.equal(expiredStats.summary.one_time,0);assert.equal(expiredStats.summary.active_paid,2);
        } finally {
            await client.query('ROLLBACK');
            client.release();
            await closePool();
        }
    });
