// A cancelled paid period remains eligible for grace unless an admin revoked access.
const gracePeriod = "INTERVAL '72 hours'";
const accessEnd = `CASE WHEN s.provider = 'iyzico' THEN COALESCE((
    SELECT m.paid_until + ${gracePeriod}
    FROM iyzico_memberships m
    WHERE m.user_id = s.user_id AND m.mode = 'live' AND m.access_revoked_at IS NULL
      AND m.reference_code::text = s.provider_subscription_id AND m.paid_until IS NOT NULL
    LIMIT 1
), s.end_date) ELSE s.end_date END`;

module.exports = { accessEnd, gracePeriod };
