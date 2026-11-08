const express = require('express');
const {rateLimit} = require('express-rate-limit');
const {randomUUID} = require('node:crypto');
const {query, pool} = require('../../db-v2');
const {authMiddleware} = require('../../middleware/v2/auth');
const iyzico = require('../../services/iyzico');

const router = express.Router();
const notifications = express.Router();
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const tokenPattern = /^[A-Za-z0-9_-]{1,255}$/;

router.get('/availability', authMiddleware, async (req, res) => {
    const config = iyzico.getConfig();
    res.set('Cache-Control', 'no-store').json({enabled: config?.mode === 'live' || (config?.mode === 'sandbox' && req.user.role === 'admin')});
});

router.post('/initialize', authMiddleware, rateLimit({windowMs: 60000, limit: 5}), async (req, res) => {
    const config = iyzico.getConfig();
    if (!config || (config.mode === 'sandbox' && req.user.role !== 'admin')) {
        return res.status(503).json({error: 'Premium satın alma şu anda kullanılamıyor.'});
    }
    const {identityNumber, gsmNumber, address, city} = req.body || {};
    if (typeof identityNumber !== 'string' || !/^\d{11}$/.test(identityNumber)
        || typeof gsmNumber !== 'string' || !/^\+90\d{10}$/.test(gsmNumber)
        || typeof address !== 'string' || address.trim().length < 5 || address.length > 250
        || typeof city !== 'string' || !city.trim() || city.length > 60) {
        return res.status(400).json({error: 'Kimlik numarası, telefon, fatura adresi ve şehir bilgilerini kontrol edin.'});
    }
    try {
        const user = (await query('SELECT id,email,first_name,last_name FROM users WHERE id=$1 AND is_active=true', [req.user.id])).rows[0];
        if (!user) return res.sendStatus(401);
        if (!user.first_name?.trim() || !user.last_name?.trim()) return res.status(422).json({error: 'Ödeme için profilinizde ad ve soyad bilgisi bulunmalıdır.'});
        const settings = (await query("SELECT p.id, s.value FROM subscription_plans p JOIN settings s ON s.key='monthly_price' WHERE LOWER(p.name)='premium' AND p.is_active=true ORDER BY p.created_at,p.id LIMIT 1")).rows[0];
        const price = iyzico.amount(settings?.value);
        if (!price || Number(price) <= 0) return res.status(503).json({error: 'Premium fiyatı şu anda kullanılamıyor.'});
        const id = randomUUID();
        await query('INSERT INTO iyzico_checkout_orders(id,user_id,plan_id,amount,mode) VALUES($1,$2,$3,$4,$5)', [id, user.id, settings.id, price, config.mode]);
        const country = 'Turkey';
        const result = await iyzico.request(config, iyzico.INIT, {
            locale: 'tr', conversationId: id, basketId: id, price, paidPrice: price, currency: 'TRY',
            paymentGroup: 'PRODUCT', callbackUrl: config.callbackUrl, enabledInstallments: [1],
            buyer: {id:user.id, name:user.first_name, surname:user.last_name, email:user.email,
                identityNumber, gsmNumber, registrationAddress:address.trim(), city:city.trim(), country, ip:req.ip},
            billingAddress: {contactName:user.first_name+' '+user.last_name, city:city.trim(), country, address:address.trim()},
            basketItems: [{id:'premium-monthly', name:'Premium - 1 Ay', category1:'Eğitim', itemType:'VIRTUAL', price}]
        });
        const url = iyzico.checkoutUrl(result.paymentPageUrl, config.mode);
        if (result.status !== 'success' || result.conversationId !== id || typeof result.token !== 'string'
            || !tokenPattern.test(result.token) || !url || !iyzico.verifySignature(config.secret, result.signature, [id, result.token])) {
            return res.status(502).json({error: 'iyzico ödeme formu başlatılamadı.'});
        }
        await query('UPDATE iyzico_checkout_orders SET token=$2 WHERE id=$1', [id, result.token]);
        res.set('Cache-Control', 'no-store').json({url});
    } catch {
        res.status(502).json({error: 'Ödeme formu şu anda başlatılamadı.'});
    }
});

async function settle(config, token, expectedId) {
    if (!config || typeof token !== 'string' || !tokenPattern.test(token)) return null;
    const order = (await query('SELECT * FROM iyzico_checkout_orders WHERE token=$1 AND mode=$2', [token, config.mode])).rows[0];
    if (!order || (expectedId && order.id !== expectedId)) return null;
    if (order.completed_at) return order;
    const result = await iyzico.request(config, iyzico.RETRIEVE, {locale:'tr', conversationId:order.id, token});
    if (!iyzico.validResult(result, order, config.secret)) return order;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const updated = (await client.query(`UPDATE iyzico_checkout_orders SET completed_at=NOW(),payment_id=$2
            WHERE id=$1 AND completed_at IS NULL RETURNING *`, [order.id, result.paymentId])).rows[0];
        if (updated && config.mode === 'live') {
            await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [order.user_id]);
            const period = (await client.query(`SELECT GREATEST(NOW(),
                (SELECT MAX(end_date) FROM subscriptions WHERE user_id=$1 AND COALESCE(LOWER(status),'active') NOT IN ('expired','cancelled')),
                (SELECT MAX(expires_at) FROM user_subscriptions WHERE user_id=$1 AND status='active')) AS starts_at`, [order.user_id])).rows[0];
            await client.query(`INSERT INTO payments(user_id,iyzi_payment_id,paid_price,currency,status,provider,provider_order_id)
                VALUES($1,$2,$3,'TRY','SUCCESS','iyzico',$4)`, [order.user_id,result.paymentId,order.amount,order.id]);
            await client.query(`INSERT INTO subscriptions(user_id,plan,status,start_date,end_date,auto_renew,provider,provider_order_id)
                VALUES($1,'premium','active',NOW(),$2::timestamptz + INTERVAL '1 month',false,'iyzico',$3)`, [order.user_id,period.starts_at,order.id]);
            await client.query(`INSERT INTO user_subscriptions(user_id,plan_id,status,starts_at,expires_at,payment_provider_id)
                VALUES($1,$2,'active',NOW(),$3::timestamptz + INTERVAL '1 month',$4)`, [order.user_id,order.plan_id,period.starts_at,result.paymentId]);
        }
        await client.query('COMMIT');
        return updated || (await client.query('SELECT * FROM iyzico_checkout_orders WHERE id=$1',[order.id])).rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

router.get('/orders/:id', authMiddleware, async (req, res) => {
    if (!uuid.test(req.params.id)) return res.sendStatus(404);
    try {
        const order = (await query('SELECT completed_at,mode FROM iyzico_checkout_orders WHERE id=$1 AND user_id=$2', [req.params.id,req.user.id])).rows[0];
        if (!order) return res.sendStatus(404);
        res.set('Cache-Control', 'no-store').json({completed: Boolean(order.completed_at), sandbox: order.mode === 'sandbox'});
    } catch {
        res.sendStatus(503);
    }
});

const notificationMiddleware = [rateLimit({windowMs: 60000, limit: 90}), express.json({limit:'8kb'}), express.urlencoded({extended:false, limit:'8kb'})];
notifications.post('/callback', notificationMiddleware, async (req, res) => {
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
    try {
        const order = await settle(iyzico.getConfig(), req.body?.token);
        if (!order) return res.sendStatus(404);
        return res.redirect(303, '/?paymentOrder=' + order.id);
    } catch {
        return res.status(503).send('Ödeme sonucu şu anda doğrulanamadı. Lütfen bu sayfayı daha sonra tekrar deneyin.');
    }
});

notifications.post('/webhook', notificationMiddleware, async (req, res) => {
    const config = iyzico.getConfig();
    if (!config) return res.sendStatus(503);
    const {iyziEventType,iyziPaymentId,token,paymentConversationId,status} = req.body || {};
    if (!iyzico.verifyWebhook(config.secret, req.get('X-IYZ-SIGNATURE-V3'), [iyziEventType,iyziPaymentId,token,paymentConversationId,status])) return res.sendStatus(401);
    if (!['CHECKOUT_FORM_AUTH','CHECKOUTFORM_AUTH'].includes(iyziEventType) || status !== 'SUCCESS') return res.sendStatus(204);
    if (typeof paymentConversationId !== 'string' || !uuid.test(paymentConversationId)) return res.sendStatus(400);
    try {
        const order = await settle(config, token, paymentConversationId);
        return res.sendStatus(!order ? 404 : order.completed_at ? 204 : 503);
    } catch {
        return res.sendStatus(503);
    }
});

module.exports = {router, notifications};
