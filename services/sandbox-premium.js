const { query } = require('../db-v2');

async function getSandboxPremium(userId) {
    if (process.env.IYZICO_MODE !== 'sandbox') return null;
    const { rows } = await query(`
        SELECT m.id, m.paid_since AS start_date, m.paid_until AS end_date,
               m.closed_at AS cancelled_at, 'iyzico_sandbox' AS provider
        FROM iyzico_memberships m
        JOIN users u ON u.id = m.user_id
        WHERE m.user_id = $1 AND u.role = 'admin' AND u.is_active
          AND m.mode = 'sandbox' AND m.reference_code IS NOT NULL AND m.paid_until > NOW()
        ORDER BY m.paid_until DESC LIMIT 1
    `, [userId]);
    return rows[0] || null;
}

module.exports = { getSandboxPremium };
