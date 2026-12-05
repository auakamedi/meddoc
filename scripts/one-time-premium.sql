-- One-time monthly Premium checkout metadata. Card and billing details remain at iyzico.
ALTER TABLE iyzico_checkout_orders ADD COLUMN IF NOT EXISTS checkout_form_html TEXT;
ALTER TABLE iyzico_checkout_orders ADD COLUMN IF NOT EXISTS checkout_expires_at TIMESTAMPTZ;
ALTER TABLE iyzico_checkout_orders ADD COLUMN IF NOT EXISTS paid_until TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS iyzico_checkout_pending ON iyzico_checkout_orders(user_id,mode,checkout_expires_at) WHERE completed_at IS NULL;

ALTER TABLE iyzico_checkout_orders ADD COLUMN IF NOT EXISTS payment_page_url TEXT;
