const { query } = require('../db-v2');
const { accessEnd } = require('./premium-access');

const statisticsSql = `
    WITH months AS (
        SELECT month, month AT TIME ZONE 'Europe/Istanbul' AS starts_at,
               (month + INTERVAL '1 month') AT TIME ZONE 'Europe/Istanbul' AS ends_at
        FROM generate_series(
            date_trunc('month', NOW() AT TIME ZONE 'Europe/Istanbul') - INTERVAL '12 months',
            date_trunc('month', NOW() AT TIME ZONE 'Europe/Istanbul'), INTERVAL '1 month'
        ) AS series(month)
    ), access_periods AS (
        SELECT user_id, paid_since AS starts_at, LEAST(paid_until + INTERVAL '72 hours', access_revoked_at) AS ends_at,
               'iyzico' AS source FROM iyzico_memberships WHERE mode='live' AND paid_until IS NOT NULL
        UNION ALL
        SELECT s.user_id, s.start_date, CASE WHEN LOWER(s.status)='cancelled' THEN LEAST(s.end_date,s.cancelled_at) ELSE ${accessEnd} END,
               CASE WHEN s.provider='iyzico_oneoff' THEN 'iyzico' ELSE 'admin' END FROM subscriptions s
        WHERE (s.provider IN ('admin','iyzico_oneoff') OR (s.provider IS NULL AND s.provider_subscription_id IS NULL))
    ), ended AS (
        SELECT DISTINCT a.user_id, a.ends_at, a.source FROM access_periods a
        WHERE a.ends_at<=NOW() AND NOT EXISTS (
            SELECT 1 FROM access_periods b WHERE b.user_id=a.user_id
            AND b.starts_at<=a.ends_at AND b.ends_at>a.ends_at
        )
    ), confirmed AS (
        SELECT DISTINCT ON (p.provider_order_id) p.user_id, p.provider_order_id, p.paid_at,
               p.paid_price::numeric AS amount
        FROM payments p
        LEFT JOIN iyzico_memberships m ON m.reference_code::text=p.provider_subscription_id
            AND m.user_id=p.user_id AND m.mode='live'
        LEFT JOIN iyzico_checkout_orders o ON o.id::text=p.provider_subscription_id AND o.user_id=p.user_id AND o.mode='live' AND o.completed_at IS NOT NULL
        WHERE ((p.provider='iyzico' AND m.user_id IS NOT NULL) OR (p.provider='iyzico_oneoff' AND o.id IS NOT NULL)) AND p.status='SUCCESS' AND p.currency='TRY'
          AND p.provider_order_id IS NOT NULL AND p.paid_price ~ '^[0-9]+([.][0-9]{1,2})?$'
        ORDER BY p.provider_order_id, p.paid_at NULLS LAST, p.created_at, p.id
    ), first_payment AS (
        SELECT user_id, MIN(paid_at) AS first_at FROM confirmed GROUP BY user_id
    ), monthly AS (
        SELECT to_char(month, 'YYYY-MM') AS month,
               COUNT(DISTINCT p.user_id)::int AS paying_users,
               COUNT(p.provider_order_id)::int AS payments,
               COALESCE(SUM(p.amount),0) AS revenue,
               (SELECT COUNT(DISTINCT e.user_id)::int FROM ended e WHERE e.ends_at>=months.starts_at AND e.ends_at<months.ends_at) AS ended_users,
               (SELECT COUNT(DISTINCT e.user_id)::int FROM ended e WHERE e.source='iyzico' AND e.ends_at>=months.starts_at AND e.ends_at<months.ends_at) AS ended_paid,
               (SELECT COUNT(DISTINCT m.user_id)::int FROM iyzico_memberships m WHERE m.mode='live' AND m.paid_until IS NOT NULL AND m.closed_at>=months.starts_at AND m.closed_at<months.ends_at AND m.closed_at<=NOW()) AS renewal_stops,
               (SELECT COUNT(DISTINCT m.user_id)::int FROM iyzico_memberships m WHERE m.mode='live' AND m.paid_until IS NOT NULL AND m.access_revoked_at>=months.starts_at AND m.access_revoked_at<months.ends_at AND m.access_revoked_at<=NOW()) AS admin_revocations,
               COUNT(DISTINCT p.user_id) FILTER (WHERE f.first_at>=months.starts_at AND f.first_at<months.ends_at)::int AS new_payers
        FROM months
        LEFT JOIN confirmed p ON p.paid_at>=months.starts_at AND p.paid_at<months.ends_at AND p.paid_at<=NOW()
        LEFT JOIN first_payment f ON f.user_id=p.user_id
        GROUP BY month, months.starts_at, months.ends_at
    ), changes AS (
        SELECT *, LAG(paying_users) OVER (ORDER BY month) AS previous_users,
               LAG(revenue) OVER (ORDER BY month) AS previous_revenue
        FROM monthly
    ), current_recurring AS (
        SELECT m.user_id, MAX(m.paid_until) AS paid_until, bool_or(m.closed_at IS NULL) AS auto_renew
        FROM iyzico_memberships m JOIN users u ON u.id=m.user_id AND u.is_active
        WHERE m.mode='live' AND m.reference_code IS NOT NULL AND m.paid_until + INTERVAL '72 hours'>NOW()
          AND m.access_revoked_at IS NULL
        GROUP BY m.user_id
    ), current_paid AS (
        SELECT user_id,MAX(paid_until) AS paid_until,bool_or(auto_renew) AS auto_renew FROM (
            SELECT * FROM current_recurring
            UNION ALL
            SELECT s.user_id,s.end_date,false FROM subscriptions s JOIN users u ON u.id=s.user_id AND u.is_active
            WHERE s.provider='iyzico_oneoff' AND s.status='active' AND (${accessEnd})>NOW()
        ) paid GROUP BY user_id
    ), current_manual AS (
        SELECT DISTINCT s.user_id FROM subscriptions s JOIN users u ON u.id=s.user_id AND u.is_active
        WHERE (s.provider='admin' OR (s.provider IS NULL AND s.provider_subscription_id IS NULL))
          AND s.end_date>NOW() AND LOWER(s.status)='active'
        UNION
        SELECT DISTINCT s.user_id FROM user_subscriptions s JOIN users u ON u.id=s.user_id AND u.is_active
        WHERE s.payment_provider_id IS NULL AND s.expires_at>NOW() AND s.status='active'
    ), current_access AS (
        SELECT user_id FROM current_paid UNION SELECT user_id FROM current_manual
    )
    SELECT (SELECT json_agg(changes ORDER BY month) FROM changes) AS months,
           json_build_object(
               'active_premium',(SELECT COUNT(*)::int FROM current_access),
               'active_paid',(SELECT COUNT(*)::int FROM current_paid),
               'active_manual',(SELECT COUNT(*)::int FROM current_manual WHERE user_id NOT IN (SELECT user_id FROM current_paid)),
               'in_grace',(SELECT COUNT(*)::int FROM current_paid WHERE paid_until<=NOW()),
               'auto_renewing',(SELECT COUNT(*)::int FROM current_paid WHERE auto_renew),
               'renewal_stopped',(SELECT COUNT(*)::int FROM current_recurring WHERE NOT auto_renew),
               'one_time',(SELECT COUNT(DISTINCT s.user_id)::int FROM subscriptions s JOIN users u ON u.id=s.user_id AND u.is_active WHERE s.provider='iyzico_oneoff' AND s.status='active' AND (${accessEnd})>NOW()),
               'expiring_soon',(SELECT COUNT(*)::int FROM current_paid WHERE paid_until>NOW() AND paid_until<=NOW()+INTERVAL '3 days'),
               'unpaid_memberships',(SELECT COUNT(DISTINCT m.user_id)::int FROM iyzico_memberships m JOIN users u ON u.id=m.user_id AND u.is_active WHERE m.mode='live' AND m.closed_at IS NULL AND m.access_revoked_at IS NULL AND m.provider_status='UNPAID'),
               'undated_payments',(SELECT COUNT(*)::int FROM confirmed WHERE paid_at IS NULL),
               'undated_amount',(SELECT COALESCE(SUM(amount),0) FROM confirmed WHERE paid_at IS NULL)
           ) AS summary
`;

async function getSubscriptionStatistics(runQuery = query) {
    const { rows: [result] } = await runQuery(statisticsSql);
    const months = (result.months || []).slice(-12).map(row => ({
        ...row,
        revenue: Number(row.revenue),
        previous_revenue: Number(row.previous_revenue),
        subscriber_change: row.paying_users - row.previous_users,
        subscriber_change_percent: row.previous_users > 0
            ? Math.round((row.paying_users - row.previous_users) / row.previous_users * 1000) / 10 : null,
        revenue_change: Math.round((Number(row.revenue) - Number(row.previous_revenue)) * 100) / 100,
        renewal_payments: row.payments - row.new_payers
    }));
    return { months, summary: result.summary, timezone: 'Europe/Istanbul', updated_at: new Date().toISOString() };
}

async function getPaymentLedger(month, runQuery = query) {
    if (!/^(20[0-9]{2})-(0[1-9]|1[0-2])$/.test(month || '')) {
        const error = new Error('Geçerli bir ay seçin.'); error.status = 400; throw error;
    }
    const { rows } = await runQuery(`WITH confirmed AS (
        SELECT DISTINCT ON (p.provider_order_id) p.id,p.user_id,p.provider_order_id,p.provider_subscription_id,p.paid_at,p.provider AS payment_type,
            p.paid_price::numeric AS amount,p.currency
        FROM payments p LEFT JOIN iyzico_memberships m ON m.reference_code::text=p.provider_subscription_id
            AND m.user_id=p.user_id AND m.mode='live'
        LEFT JOIN iyzico_checkout_orders o ON o.id::text=p.provider_subscription_id AND o.user_id=p.user_id AND o.mode='live' AND o.completed_at IS NOT NULL
        WHERE ((p.provider='iyzico' AND m.user_id IS NOT NULL) OR (p.provider='iyzico_oneoff' AND o.id IS NOT NULL)) AND p.status='SUCCESS' AND p.currency='TRY'
            AND p.provider_order_id IS NOT NULL AND p.paid_price ~ '^[0-9]+([.][0-9]{1,2})?$'
        ORDER BY p.provider_order_id,p.paid_at NULLS LAST,p.created_at,p.id
    ) SELECT p.*,u.first_name,u.last_name,u.email FROM confirmed p LEFT JOIN users u ON u.id=p.user_id
      WHERE p.paid_at>=($1||'-01')::timestamp AT TIME ZONE 'Europe/Istanbul'
        AND p.paid_at<(($1||'-01')::timestamp + INTERVAL '1 month') AT TIME ZONE 'Europe/Istanbul'
        AND p.paid_at<=NOW() ORDER BY p.paid_at DESC,p.id`, [month]);
    return rows.map(row => ({ ...row, amount: Number(row.amount) }));
}

module.exports = { getSubscriptionStatistics, getPaymentLedger };
