const express = require('express');
const {rateLimit} = require('express-rate-limit');
const {randomUUID, randomBytes, createCipheriv, createDecipheriv} = require('node:crypto');
const {query, pool} = require('../../db-v2');
const {authMiddleware} = require('../../middleware/v2/auth');
const iyzico = require('../../services/iyzico');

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

function billingFields(body) {
    const {identityNumber,gsmNumber,address,city} = body || {};
    if (typeof identityNumber !== 'string' || !/^\d{11}$/.test(identityNumber)
        || typeof gsmNumber !== 'string' || !/^\+90\d{10}$/.test(gsmNumber)
        || typeof address !== 'string' || address.trim().length < 5 || address.length > 250
        || typeof city !== 'string' || !city.trim() || city.length > 60) return null;

    return {identityNumber,gsmNumber,address:address.trim(),city:city.trim()};
}

function billingKey() {
    const key = process.env.BILLING_PROFILE_KEY;
    if (!/^[a-f0-9]{64}$/i.test(key || '')) throw new Error('Invalid billing encryption key');
    return Buffer.from(key, 'hex');
}

router.get('/billing-profile', authMiddleware, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const result = await query('SELECT encrypted_details FROM user_billing_profiles WHERE user_id=$1', [req.user.id]);
        const encrypted = result.rows[0]?.encrypted_details;
        if (!encrypted) return res.json({ billing: null });
        const [iv, tag, content] = encrypted.split('.').map(part => Buffer.from(part, 'base64'));
        const decipher = createDecipheriv('aes-256-gcm', billingKey(), iv);
        decipher.setAAD(Buffer.from(req.user.id));
        decipher.setAuthTag(tag);
        return res.json({ billing: JSON.parse(Buffer.concat([decipher.update(content), decipher.final()]).toString('utf8')) });
    } catch { return res.status(503).json({ error: 'Kayıtlı fatura bilgileri alınamadı.' }); }
});

router.put('/billing-profile', authMiddleware, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const billing = billingFields(req.body);
    if (!billing) return res.status(400).json({ error: 'Fatura bilgilerini kontrol edin.' });
    try {
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', billingKey(), iv);
        cipher.setAAD(Buffer.from(req.user.id));
        const content = Buffer.concat([cipher.update(JSON.stringify(billing)), cipher.final()]);
        const encrypted = [iv, cipher.getAuthTag(), content].map(part => part.toString('base64')).join('.');
        await query('INSERT INTO user_billing_profiles (user_id, encrypted_details) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET encrypted_details=EXCLUDED.encrypted_details', [req.user.id, encrypted]);
        return res.sendStatus(204);
    } catch { return res.status(503).json({ error: 'Fatura bilgileri kaydedilemedi.' }); }
});

router.delete('/billing-profile', authMiddleware, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        await query('DELETE FROM user_billing_profiles WHERE user_id=$1', [req.user.id]);
        return res.sendStatus(204);
    } catch { return res.status(503).json({ error: 'Fatura bilgileri silinemedi.' }); }
});

router.get('/availability', authMiddleware, (req, res) => {
    res.set('Cache-Control', 'no-store').json({enabled: enabled(configuration(), req)});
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

async function sync(config, membership, detail) {
    if (!uuid.test(detail.referenceCode || '') || !uuid.test(detail.customerReferenceCode || '')
        || detail.pricingPlanReferenceCode !== membership.pricing_code
        || (membership.reference_code && membership.reference_code !== detail.referenceCode)
        || (membership.customer_code && membership.customer_code !== detail.customerReferenceCode)) throw new Error('Subscription mismatch');

    const periods = successfulPeriods(detail, membership);
    const latest = periods.reduce((best, item) => !best || item.endPeriod > best.endPeriod ? item : best, null);
    const first = periods.reduce((best, item) => !best || item.startPeriod < best.startPeriod ? item : best, null);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const current = (await client.query('SELECT * FROM iyzico_memberships WHERE id=$1 FOR UPDATE',[membership.id])).rows[0];
        if (!current || (current.reference_code && current.reference_code !== detail.referenceCode)) throw new Error('Subscription changed');
        const closed = Boolean(current.closed_at) || terminal.includes(detail.subscriptionStatus);
        const status = current.closed_at ? current.provider_status : detail.subscriptionStatus;
        const expiry = latest ? new Date(latest.endPeriod) : null;
        const row = (await client.query(`UPDATE iyzico_memberships SET reference_code=$2,customer_code=$3,provider_status=$4,
            paid_until=GREATEST(paid_until,$5::timestamptz),closed_at=CASE WHEN $6 THEN COALESCE(closed_at,NOW()) ELSE closed_at END,
            paid_since=LEAST(paid_since,$7::timestamptz)
            WHERE id=$1 RETURNING *`, [membership.id,detail.referenceCode,detail.customerReferenceCode,status,expiry,closed,first ? new Date(first.startPeriod) : null])).rows[0];

        if (config.mode === 'live') {
            for (const order of periods) {
                const inserted = await client.query('INSERT INTO iyzico_membership_orders(reference_code,membership_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING reference_code',[order.referenceCode,row.id]);
                if (!inserted.rowCount) continue;
                const paymentId = order.paymentAttempts?.find(attempt => attempt.paymentStatus === 'SUCCESS')?.paymentId ?? null;
                await client.query(`INSERT INTO payments(user_id,iyzi_payment_id,paid_price,currency,status,provider,provider_order_id,provider_subscription_id)
                    VALUES($1,$2,$3,'TRY','SUCCESS','iyzico',$4,$5)`,[row.user_id,paymentId,row.amount,order.referenceCode,row.reference_code]);
            }
            if (row.paid_until && latest) {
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
        return row;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally { client.release(); }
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

router.post('/initialize', authMiddleware, rateLimit({windowMs:60000,limit:5}), async (req,res) => {
    const config = configuration();
    if (!enabled(config,req)) return res.status(503).json({error:'Premium aboneliği şu anda kullanılamıyor.'});
    const billing = billingFields(req.body);
    if (!billing) return res.status(400).json({error:'Fatura bilgilerini kontrol edin.'});
    const {identityNumber,gsmNumber,address,city} = billing;

    let reserved;
    try {
        const user = (await query('SELECT id,email,first_name,last_name FROM users WHERE id=$1 AND is_active=true',[req.user.id])).rows[0];
        if (!user) return res.sendStatus(401);
        if (!user.first_name?.trim() || !user.last_name?.trim()) return res.status(422).json({error:'Profilinize ad ve soyad bilgisi ekleyin.'});
        const existing = (await query('SELECT * FROM iyzico_memberships WHERE user_id=$1 AND mode=$2 AND closed_at IS NULL',[user.id,config.mode])).rows[0];
        if (existing) {
            const current = await settle(config,existing);
            if (current.paid_until && new Date(current.paid_until) > new Date()) {
                return res.set('Cache-Control','no-store').json({orderId:current.id,completed:true});
            }
            if (!current.closed_at && (current.reference_code || new Date(current.checkout_expires_at) > new Date())) {
                return res.status(409).json({error:'Devam eden bir aboneliğiniz veya ödeme oturumunuz var.'});
            }
            if (!current.reference_code) await query('UPDATE iyzico_memberships SET closed_at=NOW() WHERE id=$1 AND reference_code IS NULL AND checkout_expires_at<=NOW()',[current.id]);
        }
        const settings = (await query("SELECT p.id,s.value FROM subscription_plans p JOIN settings s ON s.key='monthly_price' WHERE LOWER(p.name)='premium' AND p.is_active=true ORDER BY p.created_at,p.id LIMIT 1")).rows[0];
        const price = iyzico.amount(settings?.value);
        const plan = await iyzico.request(config,'/v2/subscription/pricing-plans/'+config.pricingCode);
        if (!price || Number(price)<=0 || plan.status!=='success' || !validPlan(plan.data,config.pricingCode,price)) {
            return res.status(503).json({error:'iyzico aylık planı Premium fiyatıyla eşleşmiyor.'});
        }
        const id = randomUUID();
        const inserted = await query(`INSERT INTO iyzico_memberships(id,user_id,plan_id,pricing_code,amount,mode,checkout_expires_at)
            VALUES($1,$2,$3,$4,$5,$6,NOW()+INTERVAL '1 hour') ON CONFLICT DO NOTHING RETURNING id`,[id,user.id,settings.id,config.pricingCode,price,config.mode]);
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
        await query('UPDATE iyzico_memberships SET token=$2,checkout_expires_at=NOW()+make_interval(secs=>$3) WHERE id=$1',
            [id,result.token,Number.isFinite(duration)&&duration>0?duration:3600]);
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
        if(!row)return res.sendStatus(404);
        const config = configuration();
        if (enabled(config,req) && config.mode === row.mode && !row.paid_until && row.token) row = await settle(config,row);
        return res.set('Cache-Control','no-store').json({completed:Boolean(row.paid_until),sandbox:row.mode==='sandbox'});
    } catch {return res.sendStatus(503);}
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
    const config=configuration();
    if(!config)return res.sendStatus(503);
    const {iyziEventType,orderReferenceCode,subscriptionReferenceCode,customerReferenceCode}=req.body||{};
    if(!iyzico.verifyWebhook(config.secret,req.get('X-IYZ-SIGNATURE-V3'),[config.merchant,iyziEventType,subscriptionReferenceCode,orderReferenceCode,customerReferenceCode]))return res.sendStatus(401);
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

module.exports={router,notifications,cancelMembership,validPlan,successfulPeriods};
