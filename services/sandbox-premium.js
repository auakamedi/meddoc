const { query } = require('../db-v2');

async function getSandboxPremium(userId) {
    if (process.env.IYZICO_MODE !== 'sandbox') return null;
    const { rows } = await query(`
        SELECT m.id, m.paid_since AS start_date, m.paid_until AS end_date,
               m.closed_at AS cancelled_at, 'iyzico_sandbox' AS provider, m.paid_until AS access_end_date
        FROM iyzico_memberships m
        JOIN users u ON u.id = m.user_id
        WHERE m.user_id = $1 AND u.role = 'admin' AND u.is_active
          AND m.mode = 'sandbox' AND m.reference_code IS NOT NULL AND m.paid_until > NOW()
        UNION ALL
        SELECT o.id,o.completed_at,o.paid_until,NULL,'iyzico_sandbox_oneoff',o.paid_until+INTERVAL '24 hours'
        FROM iyzico_checkout_orders o JOIN users u ON u.id=o.user_id
        WHERE o.user_id=$1 AND u.role='admin' AND u.is_active AND o.mode='sandbox' AND o.completed_at IS NOT NULL AND o.paid_until+INTERVAL '24 hours'>NOW()
        ORDER BY end_date DESC LIMIT 1
    `, [userId]);
    return rows[0] || null;
}

module.exports = { getSandboxPremium };
