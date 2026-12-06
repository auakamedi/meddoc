const { accessEnd } = require('../services/premium-access');
const cron = require('node-cron');
const { query } = require('../db-v2');

async function processSubscriptions() {
    try {
        const expired = await query(`
            UPDATE subscriptions s
            SET status = 'expired'
            WHERE s.status = 'active' AND s.end_date <= NOW() AND (${accessEnd}) <= NOW()
            RETURNING id
        `);
        if (expired.rowCount) console.log(`[SUBSCRIPTION CRON] Expired ${expired.rowCount} subscription(s)`);

        // 4. Delete expired subscriptions older than 90 days from the admin list/history
        const deletedLegacy = await query(`
            DELETE FROM subscriptions
            WHERE COALESCE(provider,'') NOT IN ('iyzico','iyzico_oneoff') AND end_date IS NOT NULL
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

    const reconcile = () => require('../services/payment-reconciliation').reconcilePayments()
        .then(result => { if(result.checked || result.failed) console.log('[PAYMENT SYNC]',JSON.stringify(result)); })
        .catch(error => console.error('[PAYMENT SYNC]',error.code || error.name));
    cron.schedule('*/5 * * * *', reconcile, {timezone:'Europe/Istanbul',noOverlap:true});
    void reconcile();
    cron.schedule('* * * * *', () => require('../services/payment-receipts').flushPaymentReceipts().catch(error=>console.error('[PAYMENT RECEIPT]',error.code||error.name)), {timezone:'Europe/Istanbul',noOverlap:true});

    // Run daily at 00:05
    cron.schedule('5 0 * * *', () => {
        processSubscriptions();
    }, {
        timezone: 'Europe/Istanbul'
    });
    console.log('[SUBSCRIPTION CRON] Scheduled for 00:05 daily (Europe/Istanbul)');
}

module.exports = { startSubscriptionCron, processSubscriptions };
