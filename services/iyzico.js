const {createHmac, randomBytes, timingSafeEqual} = require('node:crypto');

const INIT = '/payment/iyzipos/checkoutform/initialize/auth/ecom';
const RETRIEVE = '/payment/iyzipos/checkoutform/auth/ecom/detail';

function getConfig() {
    const apiKey = process.env.IYZICO_API_KEY?.trim();
    const secret = process.env.IYZICO_SECRET_KEY?.trim();
    const mode = process.env.IYZICO_MODE;
    let base;
    try { base = new URL(process.env.BASE_URL); } catch { return null; }
    if (!apiKey || !secret || !['sandbox', 'live'].includes(mode) || base.protocol !== 'https:' || base.username || base.password) return null;
    return {
        apiKey, secret, mode,
        origin: mode === 'live' ? 'https://api.iyzipay.com' : 'https://sandbox-api.iyzipay.com',
        callbackUrl: new URL('/api/payment/iyzico/callback', base).href
    };
}

function mac(secret, value) {
    return createHmac('sha256', secret).update(value).digest('hex');
}

function authorization(config, path, body, nonce) {
    const signature = mac(config.secret, nonce + path + body);
    return 'IYZWSv2 ' + Buffer.from('apiKey:' + config.apiKey + '&randomKey:' + nonce + '&signature:' + signature).toString('base64');
}

async function request(config, path, data) {
    const body = data === undefined ? '' : JSON.stringify(data);
    const nonce = Date.now() + randomBytes(16).toString('hex');
    const response = await fetch(config.origin + path, {
        method: body ? 'POST' : 'GET', body: body || undefined, redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: {'Content-Type': 'application/json', Authorization: authorization(config, path, body, nonce), 'x-iyzi-rnd': nonce}
    });
    if (!response.ok) {
        const error = new Error('iyzico HTTP ' + response.status);
        error.httpStatus = response.status;
        if (response.status === 422) {
            const result = await response.json().catch(() => null);
            if (result?.status === 'failure') error.providerCode = String(result.errorCode ?? '');
        }
        throw error;
    }
    return response.json();
}

function amount(value) {
    const raw = String(value ?? '');
    if (!/^\d{1,8}(\.\d{1,2})?$/.test(raw)) return null;
    return Number(raw).toFixed(2);
}

function verifySignature(secret, signature, values) {
    if (!/^[0-9a-f]{64}$/i.test(signature || '') || values.some(value => value == null)) return false;
    return timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(mac(secret, values.join(':')), 'hex'));
}

function validResult(result, order, secret) {
    const price = amount(result.price);
    const paidPrice = amount(result.paidPrice);
    const expected = amount(order.amount);
    return result.status === 'success' && result.paymentStatus === 'SUCCESS' && result.fraudStatus === 1
        && typeof result.paymentId === 'string' && /^\d{1,100}$/.test(result.paymentId)
        && result.currency === 'TRY' && result.basketId === order.id && result.conversationId === order.id
        && result.token === order.token && expected !== null && paidPrice === expected && price === expected
        && verifySignature(secret, result.signature, [result.paymentStatus, result.paymentId, result.currency,
            result.basketId, result.conversationId, Number(paidPrice), Number(price), result.token]);
}

function verifyWebhook(secret, signature, values) {
    if (!/^[0-9a-f]{64}$/i.test(signature || '') || values.some(value => !['string','number'].includes(typeof value))) return false;
    return timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(mac(secret, secret + values.join('')), 'hex'));
}

function verifySubscriptionWebhook(secret, signature, values) {
    if (!/^[0-9a-f]{64}$/i.test(signature || '') || values.length !== 5
        || values.some(value => !['string','number'].includes(typeof value))) return false;
    const [merchant,...fields]=values;
    // Subscription V3 differs from Checkout Form: merchant ID precedes the secret.
    return timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(mac(secret,String(merchant)+secret+fields.join('')),'hex'));
}

function checkoutUrl(value, mode) {
    const host = mode === 'sandbox' ? 'sandbox-cpp.iyzipay.com' : 'cpp.iyzipay.com';
    try {
        const url = new URL(value);
        return url.origin === 'https://' + host && !url.username && !url.password ? url.href : null;
    } catch { return null; }
}

module.exports = { INIT, RETRIEVE, getConfig, request, amount, validResult, checkoutUrl, authorization, verifySignature, verifyWebhook, verifySubscriptionWebhook };
