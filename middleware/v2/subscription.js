const { accessEnd } = require('../../services/premium-access');
const { query } = require('../../db-v2');
const redis = require('redis');
const { config } = require('../../config');
const { getSandboxPremium } = require('../../services/sandbox-premium');

let redisClient;
let redisConnectPromise;

function getRedisClient() {
    if (!redisClient) {
        redisClient = redis.createClient({ url: config.redisUrl });
        redisClient.on('error', (err) => console.error('Redis Client Error', err));
    }
    return redisClient;
}

async function ensureRedisClient() {
    const client = getRedisClient();
    if (client.isOpen) return client;

    if (!redisConnectPromise) {
        redisConnectPromise = client.connect().catch((err) => {
            redisConnectPromise = null;
            throw err;
        });
    }

    await redisConnectPromise;
    return client;
}

async function subscriptionMiddleware(req, res, next) {
    const userId = req.user.id;
    try {
        const subResult = await query(`
            SELECT 1
            FROM (
                SELECT id
                FROM user_subscriptions
                WHERE user_id = $1 AND status = 'active' AND expires_at > NOW()

                UNION ALL

                SELECT id
                FROM subscriptions s
                WHERE s.user_id = $1
                  AND (${accessEnd}) > NOW()
                  AND COALESCE(LOWER(status), 'active') NOT IN ('expired', 'cancelled')
            ) premium_access
            LIMIT 1
        `, [userId]);

        if (subResult.rows.length > 0 || await getSandboxPremium(userId)) {
            req.isPremium = true;
            return next();
        }

        req.isPremium = false;

        const dailyLimitSeconds = 10 * 60;
        const today = new Date().toISOString().split('T')[0];
        const redisKey = `user:usage:${userId}:${today}`;
        const client = await ensureRedisClient();

        let usage = await client.get(redisKey);
        usage = usage ? parseInt(usage, 10) : 0;

        if (usage >= dailyLimitSeconds) {
            return res.status(402).json({ error: 'Günlük ücretsiz kullanım süreniz doldu.', allowed: false });
        }

        req.freeSecondsRemaining = dailyLimitSeconds - usage;
        next();
    } catch (err) {
        console.error('Subscription middleware error:', err);
        res.status(500).json({ error: 'Abonelik durumu kontrol edilemedi.' });
    }
}

module.exports = {
    subscriptionMiddleware,
    getRedisClient: ensureRedisClient
};
