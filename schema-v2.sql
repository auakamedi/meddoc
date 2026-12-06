-- schema-v2.sql

CREATE EXTENSION IF NOT EXISTS "pgcrypto"; -- For gen_random_uuid() in older PG versions, otherwise built-in PG13+

-- KULLANICILAR VE ROLLER
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    first_name VARCHAR(100) NOT NULL,
    last_name VARCHAR(100) NOT NULL,
    university_id UUID,
    department_id UUID,
    role VARCHAR(20) DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    is_active BOOLEAN DEFAULT true,
    admin_two_factor_enabled BOOLEAN DEFAULT false,
    admin_two_factor_secret TEXT,
    admin_two_factor_confirmed_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    last_login TIMESTAMP WITH TIME ZONE
);

-- GÜVENLİK & TOKEN
CREATE TABLE IF NOT EXISTS refresh_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    token VARCHAR(500) UNIQUE NOT NULL,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- ABONELİKLER
CREATE TABLE IF NOT EXISTS subscription_plans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(100) NOT NULL,
    monthly_price DECIMAL(10,2) NOT NULL,
    daily_free_minutes INT DEFAULT 10,
    features JSONB,
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_subscriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    plan_id UUID REFERENCES subscription_plans(id),
    status VARCHAR(20) DEFAULT 'active' CHECK (status IN ('active', 'expired', 'cancelled')),
    starts_at TIMESTAMP WITH TIME ZONE NOT NULL,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    payment_provider_id VARCHAR(255),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- İLETİŞİM
CREATE TABLE IF NOT EXISTS user_favorites (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_type VARCHAR(20) NOT NULL CHECK (item_type IN ('course', 'exam')),
    item_key TEXT NOT NULL,
    item_label TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE(user_id, item_type, item_key)
);
CREATE INDEX IF NOT EXISTS idx_user_favorites_user_created ON user_favorites(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS contact_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    sender_name VARCHAR(100) NOT NULL,
    sender_email VARCHAR(255) NOT NULL,
    subject VARCHAR(255),
    message TEXT NOT NULL,
    status VARCHAR(20) DEFAULT 'unread' CHECK (status IN ('unread', 'read', 'replied')),
    admin_reply TEXT,
    reply_read_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS contact_message_replies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    message_id UUID NOT NULL REFERENCES contact_messages(id) ON DELETE CASCADE,
    sender_type VARCHAR(20) NOT NULL CHECK (sender_type IN ('user', 'admin')),
    sender_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    body TEXT NOT NULL,
    read_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_contact_message_replies_message_created ON contact_message_replies(message_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_contact_message_replies_unread ON contact_message_replies(message_id, sender_type, read_at);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    admin_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    action VARCHAR(100) NOT NULL,
    target_type VARCHAR(100),
    target_id TEXT,
    ip_address TEXT,
    user_agent TEXT,
    request_method VARCHAR(10),
    request_path TEXT,
    metadata JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created_at ON admin_audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_admin_user_id ON admin_audit_logs(admin_user_id, created_at DESC);

-- AYARLAR
CREATE TABLE IF NOT EXISTS system_settings (
    key VARCHAR(100) PRIMARY KEY,
    value JSONB NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- ÖDEMELER 
CREATE TABLE IF NOT EXISTS payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    iyzi_payment_id VARCHAR(100),
    paid_price VARCHAR(50),
    currency VARCHAR(10) DEFAULT 'TRY',
    installment VARCHAR(10),
    card_family VARCHAR(50),
    card_type VARCHAR(50),
    card_association VARCHAR(50),
    card_brand VARCHAR(50),
    last_four_digits VARCHAR(4),
    status VARCHAR(20),
    error_message TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_payments_user_date ON payments(user_id, created_at);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;

-- KULLANIM TAKİBİ (günlük ücretsiz süre)
CREATE TABLE IF NOT EXISTS usage_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    seconds_used INT DEFAULT 30,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_usage_log_user_date ON usage_log(user_id, created_at);

CREATE TABLE IF NOT EXISTS settings (
    key VARCHAR(100) PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- ABONELİKLER (compat API)
CREATE TABLE IF NOT EXISTS subscriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    plan VARCHAR(50) DEFAULT 'monthly',
    status VARCHAR(20) DEFAULT 'active',
    start_date TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    end_date TIMESTAMP WITH TIME ZONE,
    auto_renew BOOLEAN DEFAULT true,
    user_cancelled BOOLEAN DEFAULT false,
    cancelled_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Varsayılan ayarları ekle
INSERT INTO settings (key, value) VALUES ('monthly_price', '49.99') ON CONFLICT (key) DO NOTHING;
INSERT INTO settings (key, value) VALUES ('trial_seconds', '600') ON CONFLICT (key) DO NOTHING;

-- EGITIM HIYERARSISI
CREATE TABLE IF NOT EXISTS universities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    key VARCHAR(50) UNIQUE NOT NULL,
    slug VARCHAR(255),
    name VARCHAR(255) NOT NULL,
    source_base_url TEXT,
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS departments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    university_id UUID NOT NULL REFERENCES universities(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    slug VARCHAR(255),
    source_url TEXT NOT NULL,
    source_hash VARCHAR(64),
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE(university_id, source_url)
);
CREATE INDEX IF NOT EXISTS idx_departments_university ON departments(university_id);

CREATE TABLE IF NOT EXISTS courses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    department_id UUID NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    slug VARCHAR(255),
    source_url TEXT,
    source_hash VARCHAR(64),
    year_number SMALLINT NOT NULL CHECK (year_number BETWEEN 1 AND 8),
    semester VARCHAR(20) NOT NULL CHECK (semester IN ('guz', 'bahar', 'yaz')),
    year_label VARCHAR(100) NOT NULL,
    display_order INT DEFAULT 0,
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE(department_id, name, year_number, semester)
);
CREATE INDEX IF NOT EXISTS idx_courses_department ON courses(department_id);
CREATE INDEX IF NOT EXISTS idx_courses_department_term ON courses(department_id, year_number, semester);

CREATE TABLE IF NOT EXISTS exams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id UUID NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    exam_year_label VARCHAR(50) NOT NULL,
    exam_year_start SMALLINT,
    exam_year_end SMALLINT,
    exam_type VARCHAR(20) NOT NULL CHECK (exam_type IN ('vize', 'final', 'butunleme', 'tek_ders', 'yaz_okulu', 'diger')),
    source_url TEXT,
    source_hash VARCHAR(64),
    question_count INT DEFAULT 0,
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE(course_id, title)
);
CREATE INDEX IF NOT EXISTS idx_exams_course ON exams(course_id);
CREATE INDEX IF NOT EXISTS idx_exams_course_type ON exams(course_id, exam_type);

CREATE TABLE IF NOT EXISTS questions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    exam_id UUID NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    question_no INT,
    question_text TEXT NOT NULL,
    options JSONB,
    option_a TEXT NOT NULL,
    option_b TEXT NOT NULL,
    option_c TEXT NOT NULL,
    option_d TEXT NOT NULL,
    option_e TEXT,
    correct_option CHAR(1) NOT NULL CHECK (correct_option IN ('A', 'B', 'C', 'D', 'E')),
    source_hash VARCHAR(64) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE(exam_id, question_no),
    UNIQUE(exam_id, source_hash)
);
CREATE INDEX IF NOT EXISTS idx_questions_exam ON questions(exam_id);
ALTER TABLE questions ALTER COLUMN option_a DROP NOT NULL;
ALTER TABLE questions ALTER COLUMN option_b DROP NOT NULL;
ALTER TABLE questions ALTER COLUMN option_c DROP NOT NULL;
ALTER TABLE questions ALTER COLUMN option_d DROP NOT NULL;
ALTER TABLE questions ALTER COLUMN correct_option DROP NOT NULL;
ALTER TABLE questions ADD COLUMN IF NOT EXISTS source_content JSONB;


CREATE TABLE IF NOT EXISTS user_answers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    question_id UUID REFERENCES questions(id) ON DELETE CASCADE,
    selected_idx INT,
    correct_idx INT,
    is_correct BOOLEAN NOT NULL DEFAULT false,
    course_name VARCHAR(255),
    answered_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_user_answers_user_date ON user_answers(user_id, answered_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_answers_question ON user_answers(question_id);

CREATE TABLE IF NOT EXISTS study_question_marks (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    question_id UUID NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
    skipped_at TIMESTAMPTZ,
    note TEXT NOT NULL DEFAULT '' CHECK (char_length(note) <= 1000),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, question_id)
);

ALTER TABLE study_question_marks ADD COLUMN IF NOT EXISTS note_created_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS user_question_attempts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    question_id UUID REFERENCES questions(id) ON DELETE CASCADE,
    selected_option VARCHAR(10),
    is_correct BOOLEAN NOT NULL DEFAULT false,
    time_spent_seconds INT NOT NULL DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_user_question_attempts_user_date ON user_question_attempts(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_question_attempts_question ON user_question_attempts(question_id);

CREATE TABLE IF NOT EXISTS user_question_reviews (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    question_id UUID REFERENCES questions(id) ON DELETE CASCADE,
    mastery_state VARCHAR(20) NOT NULL DEFAULT 'repeat',
    repetition_count INT NOT NULL DEFAULT 0,
    next_review_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    last_result_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE(user_id, question_id)
);
CREATE INDEX IF NOT EXISTS idx_user_question_reviews_due ON user_question_reviews(user_id, next_review_at ASC);

-- AYARLAR (key-value, admin panelden)
CREATE TABLE IF NOT EXISTS scrape_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_name VARCHAR(100) NOT NULL,
    mode VARCHAR(20) NOT NULL DEFAULT 'full' CHECK (mode IN ('full', 'incremental', 'dry_run')),
    status VARCHAR(20) NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'success', 'error', 'cancelled')),
    started_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    finished_at TIMESTAMP WITH TIME ZONE,
    summary JSONB DEFAULT '{}'::jsonb,
    error_message TEXT
);

CREATE TABLE IF NOT EXISTS scrape_issues (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id UUID REFERENCES scrape_runs(id) ON DELETE CASCADE,
    source_type VARCHAR(50) NOT NULL,
    source_url TEXT,
    issue_code VARCHAR(100) NOT NULL,
    issue_message TEXT NOT NULL,
    payload JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_scrape_issues_run ON scrape_issues(run_id);

-- Durable crawl frontier: retries and resume survive worker/container restarts.
CREATE TABLE IF NOT EXISTS scrape_tasks (
    id BIGSERIAL PRIMARY KEY,
    run_id UUID NOT NULL REFERENCES scrape_runs(id) ON DELETE CASCADE,
    kind VARCHAR(20) NOT NULL,
    task_key VARCHAR(64) NOT NULL,
    source_url TEXT,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    priority INT NOT NULL DEFAULT 10,
    attempts INT NOT NULL DEFAULT 0,
    last_error TEXT,
    available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(run_id, kind, task_key)
);
CREATE INDEX IF NOT EXISTS idx_scrape_tasks_frontier ON scrape_tasks(run_id, status, priority, available_at, id);

CREATE TABLE IF NOT EXISTS scrape_fetch_cache (
    run_id UUID NOT NULL REFERENCES scrape_runs(id) ON DELETE CASCADE,
    kind VARCHAR(20) NOT NULL,
    source_url TEXT NOT NULL,
    result JSONB NOT NULL,
    PRIMARY KEY(run_id, kind, source_url)
);

CREATE TABLE IF NOT EXISTS scrape_source_index (
    source_url TEXT PRIMARY KEY,
    stem TEXT,
    source_modified_at TIMESTAMPTZ,
    seen_run_id UUID REFERENCES scrape_runs(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_scrape_source_stem ON scrape_source_index(stem);
-- One compressed, last-successful source document per URL. Errors never erase evidence.
CREATE TABLE IF NOT EXISTS scrape_documents (
    source_url TEXT PRIMARY KEY,
    final_url TEXT,
    content_hash VARCHAR(64),
    content_gzip BYTEA,
    content_type TEXT,
    http_status INT,
    fetched_at TIMESTAMPTZ,
    last_checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_error TEXT,
    run_id UUID REFERENCES scrape_runs(id) ON DELETE SET NULL,
    parser_version TEXT
);
CREATE INDEX IF NOT EXISTS idx_scrape_documents_run ON scrape_documents(run_id);
ALTER TABLE scrape_issues ADD COLUMN IF NOT EXISTS task_id BIGINT REFERENCES scrape_tasks(id) ON DELETE SET NULL;
ALTER TABLE scrape_issues ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ;
ALTER TABLE scrape_issues ADD COLUMN IF NOT EXISTS occurrence_count INT NOT NULL DEFAULT 1;
ALTER TABLE scrape_issues ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
UPDATE scrape_issues i SET task_id=t.id FROM scrape_tasks t
WHERE i.task_id IS NULL AND t.run_id=i.run_id AND t.id=CASE WHEN i.payload->>'task_id' ~ '^\d{1,18}$' THEN (i.payload->>'task_id')::bigint ELSE NULL END;
UPDATE scrape_issues i SET resolved_at=NOW() FROM scrape_tasks t
WHERE i.task_id=t.id AND t.status='done' AND i.issue_code<>'IMPORTED_WITH_WARNINGS' AND i.resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_scrape_issues_active ON scrape_issues(run_id,task_id) WHERE resolved_at IS NULL;
UPDATE questions SET source_content=jsonb_set(source_content,'{source_question_id}',to_jsonb(substring(source_content->>'html' from 'data-id="([0-9]+)"')))
WHERE source_content->>'source_question_id' IS NULL AND substring(source_content->>'html' from 'data-id="([0-9]+)"') IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_scrape_documents_hash ON scrape_documents(content_hash) WHERE content_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_scrape_tasks_active_course ON scrape_tasks(run_id,(COALESCE(payload->>'parent_id','__unbound')),id) WHERE status IN ('pending','running') AND kind IN ('course','exam','question');

-- iyzico hosted checkout attempts. Billing identity is sent to iyzico and is not stored here.
CREATE TABLE IF NOT EXISTS iyzico_checkout_orders (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id UUID NOT NULL REFERENCES subscription_plans(id),
    amount DECIMAL(10,2) NOT NULL CHECK (amount > 0),
    mode VARCHAR(10) NOT NULL CHECK (mode IN ('sandbox', 'live')),
    token VARCHAR(255) UNIQUE,
    payment_id VARCHAR(100) UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS iyzico_memberships (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id UUID NOT NULL REFERENCES subscription_plans(id),
    pricing_code UUID NOT NULL,
    amount DECIMAL(10,2) NOT NULL CHECK (amount > 0),
    mode VARCHAR(10) NOT NULL CHECK (mode IN ('sandbox','live')),
    token VARCHAR(255) UNIQUE,
    reference_code UUID UNIQUE,
    customer_code UUID,
    provider_status TEXT,
    paid_since TIMESTAMPTZ,
    paid_until TIMESTAMPTZ,
    checkout_expires_at TIMESTAMPTZ NOT NULL,
    closed_at TIMESTAMPTZ
);
ALTER TABLE iyzico_memberships ADD COLUMN IF NOT EXISTS paid_since TIMESTAMPTZ;
ALTER TABLE iyzico_memberships ADD COLUMN IF NOT EXISTS checkout_form_html TEXT;
ALTER TABLE iyzico_memberships ADD COLUMN IF NOT EXISTS access_revoked_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS iyzico_memberships_one_open
    ON iyzico_memberships(user_id,mode) WHERE closed_at IS NULL;

CREATE TABLE IF NOT EXISTS iyzico_membership_orders (
    reference_code UUID PRIMARY KEY,
    membership_id UUID NOT NULL REFERENCES iyzico_memberships(id) ON DELETE CASCADE
);

ALTER TABLE contact_messages ADD COLUMN IF NOT EXISTS question_reviewed_at TIMESTAMPTZ;
ALTER TABLE questions ADD COLUMN IF NOT EXISTS admin_answer_corrected_at TIMESTAMPTZ;

-- One-time monthly Premium checkout metadata. Card and billing details remain at iyzico.
ALTER TABLE iyzico_checkout_orders ADD COLUMN IF NOT EXISTS checkout_form_html TEXT;
ALTER TABLE iyzico_checkout_orders ADD COLUMN IF NOT EXISTS checkout_expires_at TIMESTAMPTZ;
ALTER TABLE iyzico_checkout_orders ADD COLUMN IF NOT EXISTS paid_until TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS iyzico_checkout_pending ON iyzico_checkout_orders(user_id,mode,checkout_expires_at) WHERE completed_at IS NULL;

ALTER TABLE iyzico_checkout_orders ADD COLUMN IF NOT EXISTS payment_page_url TEXT;

-- Periodic provider reconciliation also recovers missed browser callbacks.
ALTER TABLE iyzico_checkout_orders ADD COLUMN IF NOT EXISTS reconciled_at TIMESTAMPTZ;
ALTER TABLE iyzico_memberships ADD COLUMN IF NOT EXISTS reconciled_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS payment_receipts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    reference TEXT NOT NULL,
    amount NUMERIC(10,2) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    attempted_at TIMESTAMPTZ,
    sent_at TIMESTAMPTZ,
    attempts INTEGER NOT NULL DEFAULT 0,
    UNIQUE(provider,reference)
);
