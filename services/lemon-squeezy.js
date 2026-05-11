const axios = require('axios');
const crypto = require('crypto');

const api = axios.create({
    baseURL: 'https://api.lemonsqueezy.com/v1',
    headers: {
        Accept: 'application/vnd.api+json',
        'Content-Type': 'application/vnd.api+json'
    },
    timeout: 15000
});

function getConfig() {
    return {
        apiKey: process.env.LEMON_SQUEEZY_API_KEY || '',
        storeId: process.env.LEMON_SQUEEZY_STORE_ID || '',
        variantId: process.env.LEMON_SQUEEZY_VARIANT_ID || '',
        buyUrl: process.env.LEMON_SQUEEZY_BUY_URL || '',
        webhookSecret: process.env.LEMON_SQUEEZY_WEBHOOK_SECRET || '',
        testMode: String(process.env.LEMON_SQUEEZY_TEST_MODE || 'false').toLowerCase() === 'true'
    };
}

function assertCheckoutConfig() {
    const config = getConfig();
    const missing = [];

    if (!config.apiKey) missing.push('LEMON_SQUEEZY_API_KEY');
    if (!config.storeId) missing.push('LEMON_SQUEEZY_STORE_ID');
    if (!config.variantId) missing.push('LEMON_SQUEEZY_VARIANT_ID');

    if (missing.length) {
        const err = new Error(`Missing Lemon Squeezy config: ${missing.join(', ')}`);
        err.statusCode = 503;
        throw err;
    }

    return config;
}

async function createCheckout({ email, name, userId, redirectUrl }) {
    const config = assertCheckoutConfig();

    const payload = {
        data: {
            type: 'checkouts',
            attributes: {
                product_options: {
                    redirect_url: redirectUrl,
                    enabled_variants: [Number(config.variantId)]
                },
                checkout_options: {
                    embed: true,
                    media: false,
                    logo: true,
                    discount: false
                },
                checkout_data: {
                    email,
                    name,
                    custom: {
                        user_id: String(userId)
                    }
                },
                test_mode: config.testMode
            },
            relationships: {
                store: {
                    data: { type: 'stores', id: String(config.storeId) }
                },
                variant: {
                    data: { type: 'variants', id: String(config.variantId) }
                }
            }
        }
    };

    const response = await api.post('/checkouts', payload, {
        headers: {
            Authorization: `Bearer ${config.apiKey}`
        }
    });

    const checkout = response.data?.data;
    const checkoutTestMode = checkout?.attributes?.test_mode === true;
    const checkoutStatus = checkout?.attributes?.status || null;

    // Guard against accidentally routing users into Lemon's test checkout while the app is set to live mode.
    if (!config.testMode && checkoutTestMode) {
        const err = new Error('Lemon Squeezy variant/product is still in test mode. Publish the live product/variant before enabling premium checkout.');
        err.statusCode = 502;
        err.details = { checkoutStatus, variantId: config.variantId };
        throw err;
    }

    return checkout;
}

async function cancelSubscription(subscriptionId) {
    const config = assertCheckoutConfig();

    const response = await api.patch(`/subscriptions/${subscriptionId}`, {
        data: {
            type: 'subscriptions',
            id: String(subscriptionId),
            attributes: {
                cancelled: true
            }
        }
    }, {
        headers: {
            Authorization: `Bearer ${config.apiKey}`
        }
    });

    return response.data?.data;
}

async function resumeSubscription(subscriptionId) {
    const config = assertCheckoutConfig();

    const response = await api.patch(`/subscriptions/${subscriptionId}`, {
        data: {
            type: 'subscriptions',
            id: String(subscriptionId),
            attributes: {
                cancelled: false
            }
        }
    }, {
        headers: {
            Authorization: `Bearer ${config.apiKey}`
        }
    });

    return response.data?.data;
}

function verifyWebhookSignature(rawBody, signature) {
    const { webhookSecret } = getConfig();
    if (!webhookSecret) {
        const err = new Error('Missing Lemon Squeezy webhook secret');
        err.statusCode = 503;
        throw err;
    }

    const digest = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
    const left = Buffer.from(digest, 'utf8');
    const right = Buffer.from(String(signature || ''), 'utf8');
    if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
        const err = new Error('Invalid Lemon Squeezy signature');
        err.statusCode = 401;
        throw err;
    }
}

function buildHostedCheckoutUrl({ email, name, userId }) {
    const { buyUrl } = getConfig();
    if (!buyUrl) return '';

    const url = new URL(buyUrl);
    if (email) url.searchParams.set('checkout[email]', String(email));
    if (name) url.searchParams.set('checkout[name]', String(name));
    if (userId !== undefined && userId !== null) {
        url.searchParams.set('checkout[custom][user_id]', String(userId));
    }

    return url.toString();
}

module.exports = {
    buildHostedCheckoutUrl,
    cancelSubscription,
    createCheckout,
    getConfig,
    resumeSubscription,
    verifyWebhookSignature
};

