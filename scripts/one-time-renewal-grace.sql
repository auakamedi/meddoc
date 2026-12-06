-- Apply the new 24-hour one-time access allowance to recently expired paid periods.
-- Explicit cancellations and admin revocations must remain closed.
UPDATE subscriptions SET status='active'
WHERE provider='iyzico_oneoff' AND status='expired' AND cancelled_at IS NULL
  AND end_date<=NOW() AND end_date+INTERVAL '24 hours'>NOW();
