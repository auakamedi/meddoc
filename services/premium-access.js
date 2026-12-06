// A cancelled paid period remains eligible for grace unless an admin revoked access.
const oneTimeGracePeriod = "INTERVAL '24 hours'";
const gracePeriod = "INTERVAL '72 hours'";
const accessEnd = `CASE WHEN s.provider = 'iyzico' THEN COALESCE((
    SELECT m.paid_until + ${gracePeriod}
    FROM iyzico_memberships m
    WHERE m.user_id = s.user_id AND m.mode = 'live' AND m.access_revoked_at IS NULL
      AND m.reference_code::text = s.provider_subscription_id AND m.paid_until IS NOT NULL
    LIMIT 1
), s.end_date) WHEN s.provider = 'iyzico_oneoff' AND s.cancelled_at IS NULL
    AND COALESCE(LOWER(s.status),'active') NOT IN ('cancelled','canceled','revoked')
    THEN s.end_date + ${oneTimeGracePeriod} ELSE s.end_date END`;

module.exports = { accessEnd, gracePeriod, oneTimeGracePeriod };
