const express = require('express');
const {rateLimit} = require('express-rate-limit');
const {randomUUID} = require('node:crypto');
const {query, pool} = require('../../db-v2');
const {authMiddleware} = require('../../middleware/v2/auth');
const iyzico = require('../../services/iyzico');
const oneTime = require('../../services/one-time-premium');


const router = express.Router();
const notifications = express.Router();
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const tokenPattern = /^[A-Za-z0-9_-]{1,255}$/;
const subscriptions = '/v2/subscription/subscriptions/';
const checkout = '/v2/subscription/checkoutform/';
const terminal = ['CANCELED','CANCELLED','EXPIRED','UPGRADED'];

function configuration() {
    const config = iyzico.getConfig();
    const pricingCode = process.env.IYZICO_MONTHLY_PLAN_CODE?.trim();
    const merchant = process.env.IYZICO_MERCHANT_ID?.trim();
    return config && uuid.test(pricingCode || '') && /^\d+$/.test(merchant || '') ? {...config, pricingCode, merchant} : null;
}

function enabled(config, req) {
    return Boolean(config && (config.mode === 'live' || req.user.role === 'admin'));
}

router.get('/availability', authMiddleware, async (req, res) => {
    if (req.query.purchase === 'one_time') return oneTime.availability(req,res);
    const config = configuration();
    const available = enabled(config, req);
    res.set('Cache-Control', 'no-store');
    if (!available || req.query.resume !== '1') return res.json({enabled: available});
    try {
        const {rows: [pending]} = await query(`SELECT * FROM iyzico_memberships
            WHERE user_id=$1 AND mode=$2 AND closed_at IS NULL AND reference_code IS NULL
              AND token IS NOT NULL AND checkout_form_html IS NOT NULL AND checkout_expires_at>NOW()`, [req.user.id, config.mode]);
        if (!pending) return res.json({enabled: true});
        // An unused hosted-checkout token is not a payment record. Avoid detail
        // lookups until the user returns from iyzico or a signed webhook arrives.
        return res.json({enabled:true});
    } catch {
        return res.status(503).json({error: 'Ödeme oturumu kontrol edilemedi.'});
    }
});

async function providerDetail(config, reference) {
    const response = await iyzico.request(config, subscriptions + reference);
    if (response.status !== 'success' || response.data?.referenceCode !== reference) throw new Error('Invalid subscription detail');
    return response.data;
}

function successfulPeriods(detail, membership) {
    return (Array.isArray(detail.orders) ? detail.orders : []).filter(order =>
        uuid.test(order.referenceCode || '') && order.orderStatus === 'SUCCESS' && order.currencyCode === 'TRY'
        && iyzico.amount(order.price) === iyzico.amount(membership.amount)
        && Number.isSafeInteger(order.startPeriod) && Number.isSafeInteger(order.endPeriod)
        && order.startPeriod > 0 && order.endPeriod > order.startPeriod && order.endPeriod < 8640000000000000);
}

async function sync(config, membership, detail, lockedClient) {
    if (!uuid.test(detail.referenceCode || '') || !uuid.test(detail.customerReferenceCode || '')
        || detail.pricingPlanReferenceCode !== membership.pricing_code
        || (membership.reference_code && membership.reference_code !== detail.referenceCode)
        || (membership.customer_code && membership.customer_code !== detail.customerReferenceCode)) throw new Error('Subscription mismatch');

    const periods = successfulPeriods(detail, membership);
    const latest = periods.reduce((best, item) => !best || item.endPeriod > best.endPeriod ? item : best, null);
    const first = periods.reduce((best, item) => !best || item.startPeriod < best.startPeriod ? item : best, null);
    const client = lockedClient || await pool.connect();
    const receipts = [];
    try {
        await client.query('BEGIN');
        const current = (await client.query('SELECT * FROM iyzico_memberships WHERE id=$1 FOR UPDATE',[membership.id])).rows[0];
        if (!current || (current.reference_code && current.reference_code !== detail.referenceCode)) throw new Error('Subscription changed');
        const closed = Boolean(current.closed_at) || terminal.includes(detail.subscriptionStatus);
        const status = current.closed_at ? current.provider_status : detail.subscriptionStatus;
        const expiry = latest ? new Date(latest.endPeriod) : null;
        const row = (await client.query(`UPDATE iyzico_memberships SET reference_code=$2,customer_code=$3,provider_status=$4,
            paid_until=GREATEST(paid_until,$5::timestamptz),closed_at=CASE WHEN $6 THEN COALESCE(closed_at,NOW()) ELSE closed_at END,
            paid_since=LEAST(paid_since,$7::timestamptz),checkout_form_html=NULL
            WHERE id=$1 RETURNING *`, [membership.id,detail.referenceCode,detail.customerReferenceCode,status,expiry,closed,first ? new Date(first.startPeriod) : null])).rows[0];

        if (config.mode === 'live') {
            for (const order of periods) {
                const successfulAttempt = order.paymentAttempts?.find(attempt => attempt.paymentStatus === 'SUCCESS');
                const timestamp = successfulAttempt?.createdDate;
                const paidAt = Number.isSafeInteger(timestamp) && timestamp > 0 && timestamp <= Date.now() + 300000
                    ? new Date(timestamp) : null;
                const inserted = await client.query('INSERT INTO iyzico_membership_orders(reference_code,membership_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING reference_code',[order.referenceCode,row.id]);
                if (!inserted.rowCount) {
                    if (paidAt) await client.query(`UPDATE payments SET paid_at=$3
                        WHERE provider='iyzico' AND provider_order_id=$1 AND user_id=$2 AND paid_at IS DISTINCT FROM $3::timestamptz`,
                    [order.referenceCode,row.user_id,paidAt]);
                    continue;
                }
                if (order.startPeriod > Date.now() - 86400000) receipts.push(order.referenceCode);
                await client.query("INSERT INTO payment_receipts(user_id,provider,reference,amount) VALUES($1,'iyzico',$2,$3) ON CONFLICT DO NOTHING",[row.user_id,order.referenceCode,row.amount]);
                const paymentId = successfulAttempt?.paymentId ?? null;
                await client.query(`INSERT INTO payments(user_id,iyzi_payment_id,paid_price,currency,status,provider,provider_order_id,provider_subscription_id,paid_at)
                    VALUES($1,$2,$3,'TRY','SUCCESS','iyzico',$4,$5,$6)`,[row.user_id,paymentId,row.amount,order.referenceCode,row.reference_code,paidAt]);
            }
            if (row.paid_until && latest && !row.access_revoked_at) {
                const legacy = await client.query(`UPDATE subscriptions SET end_date=GREATEST(end_date,$3),status=CASE WHEN $3>NOW() THEN 'active' ELSE status END,
                    auto_renew=$4,cancelled_at=CASE WHEN $4 THEN NULL ELSE COALESCE(cancelled_at,NOW()) END
                    WHERE user_id=$1 AND provider='iyzico' AND provider_subscription_id=$2`,[row.user_id,row.reference_code,row.paid_until,!closed]);
                if (!legacy.rowCount) await client.query(`INSERT INTO subscriptions(user_id,plan,status,start_date,end_date,auto_renew,provider,provider_subscription_id)
                    VALUES($1,'premium','active',$2,$3,$4,'iyzico',$5)`,[row.user_id,new Date(latest.startPeriod),row.paid_until,!closed,row.reference_code]);
                const v2 = await client.query(`UPDATE user_subscriptions SET expires_at=GREATEST(expires_at,$3),status=CASE WHEN $3>NOW() THEN 'active' ELSE status END
                    WHERE user_id=$1 AND payment_provider_id=$2`,[row.user_id,row.reference_code,row.paid_until]);
                if (!v2.rowCount) await client.query(`INSERT INTO user_subscriptions(user_id,plan_id,status,starts_at,expires_at,payment_provider_id)
                    VALUES($1,$2,'active',$3,$4,$5)`,[row.user_id,row.plan_id,new Date(latest.startPeriod),row.paid_until,row.reference_code]);
            }
        }
        await client.query('COMMIT');
        if(receipts.length)void require('../../services/payment-receipts').flushPaymentReceipts().catch(error=>console.error('Receipt queue:',error.code||error.name));
        return row;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally { if (!lockedClient) client.release(); }
}

async function settle(config, membership) {
    if (membership.reference_code) return sync(config,membership,await providerDetail(config,membership.reference_code));
    if (!membership.token) return membership;
    let result;
    try {
        result = await iyzico.request(config, checkout + membership.token);
    } catch (error) {
        // An unfinished checkout has no subscription to synchronize.
        if (error.httpStatus === 422 && error.providerCode === '201601') return membership;
        throw error;
    }
    // The authenticated lookup is scoped to the saved token. Sandbox can omit its echo.
    if (result.status !== 'success' || (result.token != null && result.token !== membership.token)
        || !uuid.test(result.data?.referenceCode || '')) return membership;
    if (result.data.pricingPlanReferenceCode !== membership.pricing_code) throw new Error('Checkout plan mismatch');
    const detail = await providerDetail(config,result.data.referenceCode);
    if (result.data.customerReferenceCode !== detail.customerReferenceCode) throw new Error('Checkout customer mismatch');
    return sync(config,membership,detail);
}

router.post('/initialize', authMiddleware, rateLimit({windowMs:60000,limit:5,keyGenerator:req=>req.user.id}), async (req,res) => {
    if (req.body?.purchase === 'one_time') return oneTime.initialize(req,res);
    if (req.body?.purchase && req.body.purchase !== 'recurring') return res.status(400).json({error:'Geçersiz ödeme seçeneği.'});
    const config = configuration();
    if (!enabled(config,req)) return res.status(503).json({error:'Premium aboneliği şu anda kullanılamıyor.'});
    const {identityNumber,gsmNumber,address,city} = req.body || {};
    if (typeof identityNumber !== 'string' || !/^\d{11}$/.test(identityNumber)
        || typeof gsmNumber !== 'string' || !/^\+90\d{10}$/.test(gsmNumber)
        || typeof address !== 'string' || address.trim().length < 5 || address.length > 250
        || typeof city !== 'string' || !city.trim() || city.length > 60) return res.status(400).json({error:'Fatura bilgilerini kontrol edin.'});

    let reserved;
    try {
        const user = (await query('SELECT id,email,first_name,last_name FROM users WHERE id=$1 AND is_active=true',[req.user.id])).rows[0];
        if (!user) return res.sendStatus(401);
        if (!user.first_name?.trim() || !user.last_name?.trim()) return res.status(422).json({error:'Profilinize ad ve soyad bilgisi ekleyin.'});
        const prepaid=(await query("SELECT 1 FROM subscriptions WHERE user_id=$1 AND provider='iyzico_oneoff' AND status='active' AND end_date>NOW() LIMIT 1",[user.id])).rowCount;
        if(prepaid)return res.status(409).json({error:'Tek seferlik Premium süreniz devam ediyor. Otomatik aboneliği mevcut ücretli dönem bittiğinde başlatabilirsiniz; şimdi tek seferlik süre uzatabilirsiniz.'});
        const existing = (await query('SELECT * FROM iyzico_memberships WHERE user_id=$1 AND mode=$2 AND closed_at IS NULL',[user.id,config.mode])).rows[0];
        if (existing) {
            // Only query provider subscription details once a subscription has a
            // reference code; pending checkout tokens can produce iyzico 5122 errors.
            const current = existing.reference_code ? await settle(config,existing) : existing;
            if (!current.access_revoked_at && current.paid_until && new Date(current.paid_until) > new Date()) {
                return res.set('Cache-Control','no-store').json({orderId:current.id,completed:true});
            }
            if (!current.closed_at && current.reference_code) {
                return res.status(409).json({error:'iyzico aboneliğinizin durumu henüz sonuçlanmadı. Profilinizden üyelik durumunu kontrol edin.'});
            }
            if (!current.closed_at && new Date(current.checkout_expires_at) > new Date()) {
                if (current.token && current.checkout_form_html) {
                    return res.set('Cache-Control','no-store').json({html:current.checkout_form_html,orderId:current.id});
                }
                const minutes = Math.max(1, Math.ceil((new Date(current.checkout_expires_at) - Date.now()) / 60000));
                return res.status(409).json({error:current.token
                    ? 'Önceki ödeme formu hâlâ açık. Yaklaşık ' + minutes + ' dakika sonra yeniden deneyebilirsiniz.'
                    : 'Ödeme formunuz hazırlanıyor. Birkaç saniye sonra tekrar deneyin.'});
            }
            if (!current.reference_code) await query('UPDATE iyzico_memberships SET closed_at=NOW(),checkout_form_html=NULL WHERE id=$1 AND reference_code IS NULL AND checkout_expires_at<=NOW()',[current.id]);
        }
        const remainingPaid=(await query("SELECT 1 FROM iyzico_memberships WHERE user_id=$1 AND mode=$2 AND closed_at IS NOT NULL AND access_revoked_at IS NULL AND paid_until>NOW() LIMIT 1",[user.id,config.mode])).rowCount;
        if(remainingPaid)return res.status(409).json({error:'Ödenmiş abonelik süreniz devam ediyor. Yeni otomatik aboneliği dönem bitince başlatabilirsiniz; tek seferlik uzatma kalan sürenize eklenir.'});
        const settings = (await query("SELECT p.id,s.value FROM subscription_plans p JOIN settings s ON s.key='monthly_price' WHERE LOWER(p.name)='premium' AND p.is_active=true ORDER BY p.created_at,p.id LIMIT 1")).rows[0];
        const price = iyzico.amount(settings?.value);
        const plan = await iyzico.request(config,'/v2/subscription/pricing-plans/'+config.pricingCode);
        if (!price || Number(price)<=0 || plan.status!=='success' || !validPlan(plan.data,config.pricingCode,price)) {
            return res.status(503).json({error:'iyzico aylık planı Premium fiyatıyla eşleşmiyor.'});
        }
        const id = randomUUID();
        const inserted = await query(`INSERT INTO iyzico_memberships(id,user_id,plan_id,pricing_code,amount,mode,checkout_expires_at)
            VALUES($1,$2,$3,$4,$5,$6,NOW()+INTERVAL '1 minute') ON CONFLICT DO NOTHING RETURNING id`,[id,user.id,settings.id,config.pricingCode,price,config.mode]);
        if (!inserted.rowCount) return res.status(409).json({error:'Devam eden bir ödeme oturumunuz var.'});
        reserved = id;
        const billingAddress={contactName:user.first_name+' '+user.last_name,city:city.trim(),country:'Turkey',address:address.trim()};
        const result=await iyzico.request(config,checkout+'initialize',{
            locale:'tr',conversationId:id,callbackUrl:config.callbackUrl,pricingPlanReferenceCode:config.pricingCode,
            subscriptionInitialStatus:'ACTIVE',customer:{name:user.first_name,surname:user.last_name,email:user.email,
                identityNumber,gsmNumber,billingAddress,shippingAddress:billingAddress}
        });
        if(result.status!=='success'||result.conversationId!==id||typeof result.token!=='string'||!tokenPattern.test(result.token)
            ||typeof result.checkoutFormContent!=='string'||!result.checkoutFormContent) throw new Error('Checkout initialization failed');
        const duration=Number(result.tokenExpireTime);
        await query('UPDATE iyzico_memberships SET token=$2,checkout_expires_at=NOW()+make_interval(secs=>$3),checkout_form_html=$4 WHERE id=$1',
            [id,result.token,Number.isFinite(duration)&&duration>0?duration:3600,result.checkoutFormContent]);
        reserved = null;
        return res.set('Cache-Control','no-store').json({html:result.checkoutFormContent,orderId:id});
    } catch {
        if(reserved) await query('UPDATE iyzico_memberships SET closed_at=NOW() WHERE id=$1 AND token IS NULL',[reserved]).catch(()=>{});
        return res.status(502).json({error:'iyzico abonelik formu şu anda başlatılamadı.'});
    }
});

function validPlan(plan, code, price) {
    return plan?.referenceCode===code && plan.currencyCode==='TRY' && plan.paymentInterval==='MONTHLY'
        && plan.paymentIntervalCount===1 && plan.planPaymentType==='RECURRING' && plan.status==='ACTIVE'
        && Number(plan.trialPeriodDays || 0)===0 && Number(plan.recurrenceCount || 0)===0 && iyzico.amount(plan.price)===price;
}

router.get('/orders/:id',authMiddleware,async(req,res)=>{
    if(!uuid.test(req.params.id))return res.sendStatus(404);
    try {
        let row=(await query('SELECT * FROM iyzico_memberships WHERE id=$1 AND user_id=$2',[req.params.id,req.user.id])).rows[0];
        if(!row)return await oneTime.orderStatus(req,res);
        const config = configuration();
        if (enabled(config,req) && config.mode === row.mode && !row.paid_until && row.token) row = await settle(config,row);
        return res.set('Cache-Control','no-store').json({completed:Boolean(!row.access_revoked_at && row.paid_until && new Date(row.paid_until) > new Date()),sandbox:row.mode==='sandbox'});
    } catch {return res.sendStatus(503);}
});

router.post('/renew', authMiddleware, rateLimit({windowMs:60000, limit:4,keyGenerator:req=>req.user.id}), async (req, res) => {
    const config = configuration();
    if (!enabled(config, req)) return res.status(503).json({error:'iyzico yenilemesi şu anda kullanılamıyor.'});

    let client;
    let locked = false;
    try {
        client = await pool.connect();
        locked = (await client.query('SELECT pg_try_advisory_lock(hashtextextended($1::text, 912)) AS locked',
            [req.user.id])).rows[0].locked;
        if (!locked) return res.status(409).json({error:'Yenileme kontrolünüz devam ediyor.'});

        const {rows:[membership]} = await client.query(`SELECT * FROM iyzico_memberships
            WHERE user_id=$1 AND mode=$2 AND access_revoked_at IS NULL
              AND reference_code IS NOT NULL AND paid_until IS NOT NULL
            ORDER BY (closed_at IS NULL) DESC, paid_until DESC LIMIT 1`, [req.user.id,config.mode]);
        if (!membership) return res.json({state:'checkout'});
        const paidUntil = new Date(membership.paid_until).getTime();
        const now = Date.now();
        if (paidUntil - now > 72 * 60 * 60 * 1000) {
            return res.status(409).json({error:'Yenileme işlemi bitiş tarihine üç gün kala açılır.'});
        }

        const detail = await providerDetail(config,membership.reference_code);
        const current = await sync(config,membership,detail,client);
        if (current.access_revoked_at) return res.status(409).json({error:'Bu aboneliğin erişimi iptal edilmiş.'});
        if (new Date(current.paid_until).getTime() > paidUntil) return res.json({state:'renewed'});
        if (current.closed_at) return res.json({state:paidUntil <= now ? 'checkout' : 'ends'});
        if (paidUntil > now) return res.json({state:'scheduled'});

        const failedOrder = (Array.isArray(detail.orders) ? detail.orders : []).find(order =>
            order.orderStatus === 'FAILED' && uuid.test(order.referenceCode || '')
            && order.startPeriod >= paidUntil && order.startPeriod <= now
            && order.currencyCode === 'TRY' && iyzico.amount(order.price) === iyzico.amount(current.amount));
        if (!failedOrder) return res.json({state:'waiting'});

        const retry = await iyzico.request(config,'/v2/subscription/operation/retry',{referenceCode:failedOrder.referenceCode});
        if (retry.status !== 'success') return res.status(422).json({error:'Tahsilat tamamlanamadı. Banka kartınızı kontrol edip yeniden deneyin.'});
        const confirmed = await sync(config,current,await providerDetail(config,current.reference_code),client);
        return res.json({state:new Date(confirmed.paid_until).getTime() > paidUntil ? 'renewed' : 'waiting'});
    } catch (err) {
        console.error('iyzico renewal check failed:',err.code || err.name);
        return res.status(503).json({error:'Ödeme durumu doğrulanamadı. Lütfen biraz sonra yeniden kontrol edin.'});
    } finally {
        if (client) {
            try {
                if (locked) await client.query('SELECT pg_advisory_unlock(hashtextextended($1::text, 912))',[req.user.id]);
                client.release();
            } catch (error) { client.release(error); }
        }
    }
});

async function cancelMembership(userId, reference, mode = 'live') {
    const config=iyzico.getConfig();
    if(config?.mode!==mode)throw new Error('iyzico mode not configured');
    const row=(await query(`SELECT * FROM iyzico_memberships WHERE user_id=$1 AND mode=$2 AND reference_code IS NOT NULL
        AND ($3::uuid IS NULL OR reference_code=$3) ORDER BY closed_at NULLS FIRST,checkout_expires_at DESC LIMIT 1`,[userId,config.mode,reference||null])).rows[0];
    if(!row)return false;
    if(row.closed_at)return true;
    try {
        const response = await iyzico.request(config, subscriptions + row.reference_code + '/cancel', {});
        if (response.status !== 'success') throw new Error('Cancellation not confirmed');
    } catch (error) {
        const detail=await providerDetail(config,row.reference_code);
        if(!['CANCELED','CANCELLED','EXPIRED'].includes(detail.subscriptionStatus)) throw error;
    }
    const client=await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query("UPDATE iyzico_memberships SET provider_status='CANCELED',closed_at=COALESCE(closed_at,NOW()) WHERE id=$1",[row.id]);
        if(config.mode==='live')await client.query("UPDATE subscriptions SET auto_renew=false,cancelled_at=COALESCE(cancelled_at,NOW()) WHERE user_id=$1 AND provider='iyzico' AND provider_subscription_id=$2",[userId,row.reference_code]);
        await client.query('COMMIT');
    } catch(error){await client.query('ROLLBACK');throw error;} finally{client.release();}
    return true;
}

const parseNotification=[rateLimit({windowMs:60000,limit:90}),express.json({limit:'8kb'}),express.urlencoded({extended:false,limit:'8kb'})];
notifications.post('/callback',parseNotification,async(req,res)=>{
    try {
        let handled=true;
        await oneTime.callback(req,res,()=>{handled=false;});
        if(handled)return;
    } catch {return res.status(503).send('Ödeme sonucu şu anda doğrulanamadı.');}
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
    const config=configuration();
    const token=req.body?.token;
    if(!config||typeof token!=='string'||!tokenPattern.test(token))return res.sendStatus(404);
    try {
        const row=(await query('SELECT * FROM iyzico_memberships WHERE token=$1 AND mode=$2',[token,config.mode])).rows[0];
        if(!row)return res.sendStatus(404);
        await settle(config,row);
        const destination=new URL(config.callbackUrl).origin;
        return res.type('html').send('<!doctype html><meta charset="utf-8"><p>Ödeme sonucu kaydedildi.</p><script>if(parent!==window)parent.postMessage({iyzicoOrder:'+JSON.stringify(row.id)+'},'+JSON.stringify(destination)+');else location.replace("/?paymentOrder='+row.id+'");</script>');
    } catch{return res.status(503).send('Abonelik sonucu şu anda doğrulanamadı.');}
});

notifications.post('/webhook',parseNotification,async(req,res)=>{
    if (req.body?.iyziEventType === 'CHECKOUT_FORM_AUTH') return oneTime.webhook(req,res);
    const config=configuration();
    if(!config)return res.sendStatus(503);
    const {iyziEventType,orderReferenceCode,subscriptionReferenceCode,customerReferenceCode}=req.body||{};
    if(!iyzico.verifySubscriptionWebhook(config.secret,req.get('X-IYZ-SIGNATURE-V3'),[config.merchant,iyziEventType,subscriptionReferenceCode,orderReferenceCode,customerReferenceCode]))return res.sendStatus(401);
    if(!['subscription.order.success','subscription.order.failure'].includes(iyziEventType))return res.sendStatus(204);
    if(![subscriptionReferenceCode,customerReferenceCode,orderReferenceCode].every(value=>uuid.test(value||'')))return res.sendStatus(400);
    try {
        const row=(await query('SELECT * FROM iyzico_memberships WHERE reference_code=$1 AND customer_code=$2 AND mode=$3',[subscriptionReferenceCode,customerReferenceCode,config.mode])).rows[0];
        if(!row)return res.sendStatus(503);
        const detail=await providerDetail(config,row.reference_code);
        if(iyziEventType==='subscription.order.success'&&!successfulPeriods(detail,row).some(item=>item.referenceCode===orderReferenceCode))return res.sendStatus(503);
        await sync(config,row,detail);
        return res.sendStatus(204);
    } catch{return res.sendStatus(503);}
});

module.exports={router,notifications,cancelMembership,settle,validPlan,successfulPeriods};
