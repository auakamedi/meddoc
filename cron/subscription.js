const cron = require('node-cron');
const { query } = require('../db-v2');

/**
 * Subscription Cron Job
 * Runs daily at 00:05
 * 
 * 1. Expires subscriptions that have passed their end_date and auto_renew = false
 * 2. Auto-renews subscriptions that have passed their end_date and auto_renew = true
 * 3. Downgrades subscriptions 1 day after end_date if not renewed
 */

async function processSubscriptions() {
    console.log('[SUBSCRIPTION CRON] Processing subscription renewals and expirations...');

    try {
        // 1. Expire cancelled subscriptions (auto_renew = false) that have passed their end_date
        const expired = await query(`
            UPDATE subscriptions 
            SET status = 'expired' 
            WHERE status = 'active' 
            AND end_date < NOW() 
            AND (auto_renew = false OR cancelled_at IS NOT NULL)
            RETURNING id, user_id
        `);
        if (expired.rows.length > 0) {
            console.log(`[SUBSCRIPTION CRON] Expired ${expired.rows.length} cancelled subscription(s)`);
        }

        // 2. Auto-renew non-cancelled subscriptions when the final 1-day window starts
        const toRenew = await query(`
            SELECT id, user_id, plan, end_date
            FROM subscriptions 
            WHERE status = 'active' 
            AND end_date <= NOW() + INTERVAL '1 day'
            AND auto_renew = true 
            AND user_cancelled = false
            AND cancelled_at IS NULL
        `);

        for (const sub of toRenew.rows) {
            try {
                await query(`
                    UPDATE subscriptions
                    SET end_date = end_date + INTERVAL '1 month',
                        status = 'active',
                        auto_renew = true,
                        user_cancelled = false,
                        cancelled_at = NULL
                    WHERE id = $1
                `, [sub.id]);

                console.log(`[SUBSCRIPTION CRON] Auto-renewed subscription for user ${sub.user_id} before expiry window closed`);
            } catch (renewErr) {
                console.error(`[SUBSCRIPTION CRON] Failed to renew subscription ${sub.id}:`, renewErr.message);
            }
        }

        // 3. Downgrade subscriptions that are 1 day past end_date and haven't been renewed
        // (This handles edge cases where renewal failed or was not processed)
        const toDowngrade = await query(`
            UPDATE subscriptions 
            SET status = 'expired' 
            WHERE status = 'active' 
            AND end_date < NOW() - INTERVAL '1 day'
            RETURNING id, user_id
        `);
        if (toDowngrade.rows.length > 0) {
            console.log(`[SUBSCRIPTION CRON] Force-expired ${toDowngrade.rows.length} overdue subscription(s)`);
        }

        // 4. Delete expired subscriptions older than 90 days from the admin list/history
        const deletedLegacy = await query(`
            DELETE FROM subscriptions
            WHERE end_date IS NOT NULL
              AND end_date < NOW() - INTERVAL '90 days'
              AND (
                    status = 'expired'
                    OR (status = 'active' AND end_date < NOW())
                  )
            RETURNING id
        `);
        if (deletedLegacy.rows.length > 0) {
            console.log(`[SUBSCRIPTION CRON] Deleted ${deletedLegacy.rows.length} expired legacy subscription(s) older than 90 days`);
        }

        const deletedV2 = await query(`
            DELETE FROM user_subscriptions
            WHERE expires_at < NOW() - INTERVAL '90 days'
              AND status = 'expired'
            RETURNING id
        `).catch(() => ({ rows: [] }));
        if (deletedV2.rows.length > 0) {
            console.log(`[SUBSCRIPTION CRON] Deleted ${deletedV2.rows.length} expired v2 subscription record(s) older than 90 days`);
        }

        console.log('[SUBSCRIPTION CRON] Processing complete.');
    } catch (err) {
        console.error('[SUBSCRIPTION CRON] Error:', err);
    }
}

function startSubscriptionCron() {
    console.log('[BACKUP CRON] Disabled. Backups are manual-only from the admin panel.');

    // Run daily at 00:05
    cron.schedule('5 0 * * *', () => {
        processSubscriptions();
    }, {
        timezone: 'Europe/Istanbul'
    });
    console.log('[SUBSCRIPTION CRON] Scheduled for 00:05 daily (Europe/Istanbul)');
}

module.exports = { startSubscriptionCron, processSubscriptions };
