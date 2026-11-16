const { accessEnd } = require('../../services/premium-access');
const express = require('express');
const router = express.Router();
const { authMiddleware } = require('../../middleware/v2/auth');
const { subscriptionMiddleware, getRedisClient } = require('../../middleware/v2/subscription');
const { query } = require('../../db-v2');
const { getSandboxPremium } = require('../../services/sandbox-premium');

router.get('/status', authMiddleware, async (req, res) => {
    try {
        const userId = req.user.id;

        const subResult = await query(`
            SELECT s.*, p.name as plan_name, p.daily_free_minutes
            FROM user_subscriptions s
            JOIN subscription_plans p ON s.plan_id = p.id
            WHERE s.user_id = $1 AND s.status = 'active' AND s.expires_at > NOW()
            ORDER BY s.expires_at DESC LIMIT 1
        `, [userId]);

        let hasActiveSubscription = subResult.rows.length > 0;
        let subscriptionContent = hasActiveSubscription ? subResult.rows[0] : null;

        if (!hasActiveSubscription) {
            const legacyResult = await query(`
                SELECT
                    id,
                    'Premium' AS plan_name,
                    NULL::int AS daily_free_minutes,
                    start_date AS starts_at,
                    end_date AS expires_at,
                    status,
                    provider_subscription_id AS payment_provider_id
                FROM subscriptions s
                WHERE s.user_id = $1
                  AND (${accessEnd}) > NOW()
                  AND COALESCE(LOWER(status), 'active') NOT IN ('expired', 'cancelled')
                ORDER BY end_date DESC
                LIMIT 1
            `, [userId]);

            hasActiveSubscription = legacyResult.rows.length > 0;
            subscriptionContent = hasActiveSubscription ? legacyResult.rows[0] : null;
        }

        if (!hasActiveSubscription) {
            const sandbox = await getSandboxPremium(userId);
            if (sandbox) {
                hasActiveSubscription = true;
                subscriptionContent = { id: sandbox.id, plan_name: 'Premium (Sandbox)', expires_at: sandbox.end_date };
            }
        }

        const today = new Date().toISOString().split('T')[0];
        const redisKey = `user:usage:${userId}:${today}`;
        const redisClient = await getRedisClient();
        const usageRes = await redisClient.get(redisKey);
        const todayUsage = usageRes ? parseInt(usageRes, 10) : 0;
        const defaultDailySeconds = 10 * 60;

        res.json({
            isPremium: hasActiveSubscription,
            planDetails: subscriptionContent,
            dailyRemainingSeconds: hasActiveSubscription ? null : Math.max(0, defaultDailySeconds - todayUsage)
        });
    } catch (err) {
        console.error('Subscription check error:', err);
        res.status(500).json({ error: 'Abonelik bilgileri alınamadı.' });
    }
});

router.post('/tick', authMiddleware, async (req, res) => {
    try {
        const userId = req.user.id;

        const subResult = await query(`
            SELECT 1
            FROM (
                SELECT id
                FROM user_subscriptions
                WHERE user_id = $1 AND status = 'active' AND expires_at > NOW()

                UNION ALL

                SELECT id
                FROM subscriptions
                WHERE user_id = $1
                  AND end_date > NOW()
                  AND COALESCE(LOWER(status), 'active') NOT IN ('expired', 'cancelled')
            ) premium_access
            LIMIT 1
        `, [userId]);

        const isPremium = subResult.rows.length > 0 || Boolean(await getSandboxPremium(userId));

        if (isPremium) {
            return res.json({ allowed: true, unlimited: true });
        }

        const today = new Date().toISOString().split('T')[0];
        const redisKey = `user:usage:${userId}:${today}`;
        const defaultDailySeconds = 10 * 60;
        const redisClient = await getRedisClient();

        let usage = await redisClient.get(redisKey);
        usage = usage ? parseInt(usage, 10) : 0;

        if (usage >= defaultDailySeconds) {
            return res.status(402).json({ error: 'Günlük ücretsiz kullanım süreniz doldu.', allowed: false });
        }

        const tickAmount = 30;
        usage += tickAmount;
        await redisClient.setEx(redisKey, 86400, usage.toString());

        res.json({ allowed: true, remaining: Math.max(0, defaultDailySeconds - usage) });
    } catch (err) {
        console.error('Usage tick error:', err);
        res.status(500).json({ error: 'Süre takip edilemedi.' });
    }
});

module.exports = router;
