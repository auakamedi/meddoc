-- schema-v2.sql

CREATE EXTENSION IF NOT EXISTS "pgcrypto"; -- For gen_random_uuid() in older PG versions, otherwise built-in PG13+

-- KULLANICILAR VE ROLLER
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    first_name VARCHAR(100) NOT NULL,
    last_name VARCHAR(100) NOT NULL,
    role VARCHAR(20) DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    university_id UUID,
    department_id UUID,
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    last_login TIMESTAMP WITH TIME ZONE
);

CREATE INDEX IF NOT EXISTS idx_users_university_department ON users(university_id, department_id);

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

-- EĞİTİM İÇERİĞİ HİYERARŞİSİ
CREATE TABLE IF NOT EXISTS universities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(255) UNIQUE NOT NULL,
    source_url VARCHAR(500),
    is_active BOOLEAN DEFAULT true
);

CREATE TABLE IF NOT EXISTS departments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    university_id UUID REFERENCES universities(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS courses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    department_id UUID REFERENCES departments(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS exams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id UUID REFERENCES courses(id) ON DELETE CASCADE,
    year VARCHAR(50), 
    term VARCHAR(50), 
    type VARCHAR(50), 
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS questions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    exam_id UUID REFERENCES exams(id) ON DELETE CASCADE,
    question_text TEXT NOT NULL,
    options JSONB NOT NULL, 
    explanation TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_questions_exam_id ON questions(exam_id);

-- ÇALIŞMA & İSTATİSTİK
CREATE TABLE IF NOT EXISTS user_question_attempts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    question_id UUID REFERENCES questions(id) ON DELETE CASCADE,
    selected_option VARCHAR(10),
    is_correct BOOLEAN NOT NULL,
    time_spent_seconds INT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_attempts_user_date ON user_question_attempts(user_id, created_at);

-- SCRAPER YÖNETİMİ
CREATE TABLE IF NOT EXISTS scraper_sources (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(100),
    url VARCHAR(500) NOT NULL,
    university_id UUID REFERENCES universities(id),
    is_active BOOLEAN DEFAULT true,
    last_scraped_at TIMESTAMP WITH TIME ZONE,
    source_type VARCHAR(30),
    source_key VARCHAR(255),
    parent_url VARCHAR(500),
    last_content_hash VARCHAR(64),
    last_status VARCHAR(20),
    last_error TEXT,
    meta JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS scraper_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_id UUID REFERENCES scraper_sources(id) ON DELETE SET NULL,
    status VARCHAR(20) CHECK (status IN ('success', 'error', 'running')),
    duration_seconds INT,
    questions_added INT DEFAULT 0,
    error_message TEXT,
    log_data JSONB,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- İLETİŞİM
CREATE TABLE IF NOT EXISTS contact_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sender_name VARCHAR(100) NOT NULL,
    sender_email VARCHAR(255) NOT NULL,
    subject VARCHAR(255),
    message TEXT NOT NULL,
    status VARCHAR(20) DEFAULT 'unread' CHECK (status IN ('unread', 'read', 'replied')),
    admin_reply TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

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

-- KULLANICI CEVAPLARI (compat API)
CREATE TABLE IF NOT EXISTS user_answers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    question_id UUID REFERENCES questions(id) ON DELETE CASCADE,
    selected_idx INT NOT NULL,
    correct_idx INT NOT NULL,
    is_correct BOOLEAN NOT NULL,
    course_name VARCHAR(255),
    answered_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_user_answers_user ON user_answers(user_id, answered_at);

-- KULLANIM TAKİBİ (günlük ücretsiz süre)
CREATE TABLE IF NOT EXISTS usage_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    seconds_used INT DEFAULT 30,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_usage_log_user_date ON usage_log(user_id, created_at);

-- AYARLAR (key-value, admin panelden)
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
    cancelled_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Varsayılan ayarları ekle
INSERT INTO settings (key, value) VALUES ('monthly_price', '49.99') ON CONFLICT (key) DO NOTHING;
INSERT INTO settings (key, value) VALUES ('trial_seconds', '600') ON CONFLICT (key) DO NOTHING;

-- SCRAPER EVOLUTION
ALTER TABLE universities ADD COLUMN IF NOT EXISTS slug VARCHAR(150);
ALTER TABLE departments ADD COLUMN IF NOT EXISTS slug VARCHAR(200);
ALTER TABLE departments ADD COLUMN IF NOT EXISTS source_url VARCHAR(500);
ALTER TABLE courses ADD COLUMN IF NOT EXISTS slug VARCHAR(220);
ALTER TABLE courses ADD COLUMN IF NOT EXISTS source_url VARCHAR(500);
ALTER TABLE courses ADD COLUMN IF NOT EXISTS year_number INT;
ALTER TABLE courses ADD COLUMN IF NOT EXISTS semester VARCHAR(20);
ALTER TABLE courses ADD COLUMN IF NOT EXISTS year_label VARCHAR(50);
ALTER TABLE exams ADD COLUMN IF NOT EXISTS source_url VARCHAR(500);
ALTER TABLE exams ADD COLUMN IF NOT EXISTS source_key VARCHAR(255);
ALTER TABLE exams ADD COLUMN IF NOT EXISTS title VARCHAR(255);
ALTER TABLE exams ADD COLUMN IF NOT EXISTS question_count INT DEFAULT 0;
ALTER TABLE questions ADD COLUMN IF NOT EXISTS source_url VARCHAR(500);
ALTER TABLE questions ADD COLUMN IF NOT EXISTS source_question_no INT;
ALTER TABLE questions ADD COLUMN IF NOT EXISTS source_hash VARCHAR(64);
ALTER TABLE scraper_sources ADD COLUMN IF NOT EXISTS source_type VARCHAR(30);
ALTER TABLE scraper_sources ADD COLUMN IF NOT EXISTS source_key VARCHAR(255);
ALTER TABLE scraper_sources ADD COLUMN IF NOT EXISTS parent_url VARCHAR(500);
ALTER TABLE scraper_sources ADD COLUMN IF NOT EXISTS last_content_hash VARCHAR(64);
ALTER TABLE scraper_sources ADD COLUMN IF NOT EXISTS last_status VARCHAR(20);
ALTER TABLE scraper_sources ADD COLUMN IF NOT EXISTS last_error TEXT;
ALTER TABLE scraper_sources ADD COLUMN IF NOT EXISTS meta JSONB DEFAULT '{}'::jsonb;
ALTER TABLE scraper_sources ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
ALTER TABLE scraper_sources ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();

CREATE UNIQUE INDEX IF NOT EXISTS idx_departments_university_name_unique ON departments(university_id, name);
CREATE UNIQUE INDEX IF NOT EXISTS idx_courses_dept_name_term_unique ON courses(department_id, name, COALESCE(year_number, 0), COALESCE(semester, ''));
CREATE UNIQUE INDEX IF NOT EXISTS idx_exams_course_identity_unique ON exams(course_id, COALESCE(year, ''), COALESCE(term, ''), COALESCE(type, ''));
CREATE UNIQUE INDEX IF NOT EXISTS idx_exams_source_key_unique ON exams(source_key);
CREATE UNIQUE INDEX IF NOT EXISTS idx_questions_source_hash_unique ON questions(source_hash);
CREATE UNIQUE INDEX IF NOT EXISTS idx_scraper_sources_source_key_unique ON scraper_sources(source_key);
CREATE INDEX IF NOT EXISTS idx_scraper_sources_type_status ON scraper_sources(source_type, last_status);

