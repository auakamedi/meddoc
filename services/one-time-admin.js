const {query} = require('../db-v2');

async function manageOneTimeAccess(id, action) {
    if (action === 'cancel-access') {
        // Renewal purchases may have several overlapping periods. Close them together.
        return query(`UPDATE subscriptions SET status='cancelled',auto_renew=false,
            cancelled_at=COALESCE(cancelled_at,NOW()),end_date=LEAST(end_date,NOW())
            WHERE provider='iyzico_oneoff' AND status='active' AND user_id=(
                SELECT user_id FROM subscriptions WHERE id=$1 AND provider='iyzico_oneoff') RETURNING id`,[id]);
    }
    if (action === 'restore-access') {
        // Restore the purchased entitlement, never manufacture a new paid month.
        return query(`UPDATE subscriptions s SET status='active',auto_renew=false,cancelled_at=NULL,end_date=o.paid_until
            FROM iyzico_checkout_orders o WHERE s.id=$1 AND s.provider='iyzico_oneoff'
              AND o.id::text=s.provider_subscription_id AND o.user_id=s.user_id AND o.mode='live'
              AND o.completed_at IS NOT NULL AND o.paid_until>NOW() RETURNING s.id`,[id]);
    }
    throw new Error('Unsupported one-time access action');
}

module.exports={manageOneTimeAccess};
