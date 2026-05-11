const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { config } = require('./config');

const pool = new Pool({
    connectionString: config.databaseUrl,
    ssl: config.databaseSsl ? { rejectUnauthorized: false } : false,
});

pool.on('error', (err) => {
    console.error('Unexpected error on idle pg client', err);
});

async function query(text, params) {
    const start = Date.now();
    const res = await pool.query(text, params);
    const duration = Date.now() - start;
    return res;
}

async function seedAdminUser(client) {
    if (!config.seedDefaultAdmin) return;

    const adminExists = await client.query('SELECT id FROM users WHERE email = $1 LIMIT 1', [config.seedAdminEmail]);
    if (adminExists.rows.length > 0) return;

    const hash = await bcrypt.hash(config.seedAdminPassword, 10);
    await client.query(`
        INSERT INTO users (email, password_hash, first_name, last_name, role, is_active)
        VALUES ($1, $2, $3, $4, 'admin', true)
    `, [config.seedAdminEmail, hash, 'Admin', 'User']);

    console.log(`Seeded admin user: ${config.seedAdminEmail}`);
}

async function patchLegacyEducationSchema(client) {
    await client.query(`
        DO $$
        BEGIN
            IF EXISTS (
                SELECT 1
                FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = 'universities'
            ) THEN
                ALTER TABLE universities ADD COLUMN IF NOT EXISTS key VARCHAR(100);
                ALTER TABLE universities ADD COLUMN IF NOT EXISTS slug VARCHAR(255);
                ALTER TABLE universities ADD COLUMN IF NOT EXISTS source_base_url TEXT;
                ALTER TABLE universities ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
                ALTER TABLE universities ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
                ALTER TABLE universities ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
            END IF;

            IF EXISTS (
                SELECT 1
                FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = 'departments'
            ) THEN
                ALTER TABLE departments ADD COLUMN IF NOT EXISTS university_id UUID;
                ALTER TABLE departments ADD COLUMN IF NOT EXISTS slug VARCHAR(255);
                ALTER TABLE departments ADD COLUMN IF NOT EXISTS source_url TEXT;
                ALTER TABLE departments ADD COLUMN IF NOT EXISTS source_hash VARCHAR(64);
                ALTER TABLE departments ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
                ALTER TABLE departments ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
                ALTER TABLE departments ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
            END IF;

            IF EXISTS (
                SELECT 1
                FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = 'courses'
            ) THEN
                ALTER TABLE courses ADD COLUMN IF NOT EXISTS department_id UUID;
                ALTER TABLE courses ADD COLUMN IF NOT EXISTS slug VARCHAR(255);
                ALTER TABLE courses ADD COLUMN IF NOT EXISTS year_number SMALLINT;
                ALTER TABLE courses ADD COLUMN IF NOT EXISTS semester VARCHAR(20);
                ALTER TABLE courses ADD COLUMN IF NOT EXISTS year_label VARCHAR(50);
                ALTER TABLE courses ADD COLUMN IF NOT EXISTS source_url TEXT;
                ALTER TABLE courses ADD COLUMN IF NOT EXISTS source_hash VARCHAR(64);
                ALTER TABLE courses ADD COLUMN IF NOT EXISTS display_order INT DEFAULT 0;
                ALTER TABLE courses ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
                ALTER TABLE courses ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
                ALTER TABLE courses ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
            END IF;

            IF EXISTS (
                SELECT 1
                FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = 'exams'
            ) THEN
                ALTER TABLE exams ADD COLUMN IF NOT EXISTS exam_year_label VARCHAR(50);
                ALTER TABLE exams ADD COLUMN IF NOT EXISTS exam_year_start SMALLINT;
                ALTER TABLE exams ADD COLUMN IF NOT EXISTS exam_year_end SMALLINT;
                ALTER TABLE exams ADD COLUMN IF NOT EXISTS exam_type VARCHAR(20);
                ALTER TABLE exams ADD COLUMN IF NOT EXISTS source_url TEXT;
                ALTER TABLE exams ADD COLUMN IF NOT EXISTS source_hash VARCHAR(64);
                ALTER TABLE exams ADD COLUMN IF NOT EXISTS question_count INT DEFAULT 0;
                ALTER TABLE exams ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
                ALTER TABLE exams ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
                ALTER TABLE exams ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
            END IF;

            IF EXISTS (
                SELECT 1
                FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = 'questions'
            ) THEN
                ALTER TABLE questions ADD COLUMN IF NOT EXISTS question_no INT;
                ALTER TABLE questions ADD COLUMN IF NOT EXISTS options JSONB;
                ALTER TABLE questions ADD COLUMN IF NOT EXISTS option_a TEXT;
                ALTER TABLE questions ADD COLUMN IF NOT EXISTS option_b TEXT;
                ALTER TABLE questions ADD COLUMN IF NOT EXISTS option_c TEXT;
                ALTER TABLE questions ADD COLUMN IF NOT EXISTS option_d TEXT;
                ALTER TABLE questions ADD COLUMN IF NOT EXISTS option_e TEXT;
                ALTER TABLE questions ADD COLUMN IF NOT EXISTS correct_option CHAR(1);
                ALTER TABLE questions ADD COLUMN IF NOT EXISTS source_hash VARCHAR(64);
                ALTER TABLE questions ADD COLUMN IF NOT EXISTS explanation TEXT;
                ALTER TABLE questions ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
                ALTER TABLE questions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
                ALTER TABLE questions ALTER COLUMN option_e DROP NOT NULL;
            END IF;
        END $$;
    `);

    await client.query(`
        DROP INDEX IF EXISTS idx_exams_course_identity_unique;
        DROP INDEX IF EXISTS idx_questions_source_hash_unique;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_universities_key_unique ON universities(key);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_departments_university_source_unique ON departments(university_id, source_url);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_courses_department_identity_unique ON courses(department_id, name, year_number, semester);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_exams_course_title_unique ON exams(course_id, title);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_questions_exam_source_hash_unique ON questions(exam_id, source_hash);
    `).catch(() => {});
}

async function migrateV2() {
    const client = await pool.connect();
    const advisoryLockId = 82146123;

    try {
        console.log('Starting PostgreSQL migration...');
        await client.query('SELECT pg_advisory_lock($1)', [advisoryLockId]);

        const schemaPath = path.join(__dirname, 'schema-v2.sql');
        if (fs.existsSync(schemaPath)) {
            await patchLegacyEducationSchema(client);
            const schemaSql = fs.readFileSync(schemaPath, 'utf8');
            await client.query(schemaSql);
            await client.query(`
                INSERT INTO settings (key, value) VALUES
                ('site_name', 'Açık ve Uzaktan Akademi'),
                ('monthly_price', '49.99'),
                ('trial_seconds', '600'),
                ('registration_enabled', 'true'),
                ('maintenance_mode', 'false')
                ON CONFLICT (key) DO NOTHING
            `);

            await client.query(`
                INSERT INTO subscription_plans (name, monthly_price, daily_free_minutes, is_active)
                SELECT 'Premium', 49.99, 10, true
                WHERE NOT EXISTS (SELECT 1 FROM subscription_plans WHERE name = 'Premium')
            `);

            await seedAdminUser(client);
            console.log('PostgreSQL migration completed successfully.');

            await client.query(`
                ALTER TABLE users ADD COLUMN IF NOT EXISTS university_id UUID;
                ALTER TABLE users ADD COLUMN IF NOT EXISTS department_id UUID;
                ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_two_factor_enabled BOOLEAN DEFAULT false;
                ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_two_factor_secret TEXT;
                ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_two_factor_confirmed_at TIMESTAMP WITH TIME ZONE;
                ALTER TABLE universities ADD COLUMN IF NOT EXISTS slug VARCHAR(255);
                ALTER TABLE contact_messages ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE SET NULL;
                ALTER TABLE contact_messages ADD COLUMN IF NOT EXISTS reply_read_at TIMESTAMP WITH TIME ZONE;

                ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS auto_renew BOOLEAN DEFAULT true;
                ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS user_cancelled BOOLEAN DEFAULT false;
                ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMP WITH TIME ZONE;
                ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS provider VARCHAR(50);
                ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS provider_subscription_id VARCHAR(255);
                ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS provider_variant_id VARCHAR(255);
                ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS provider_order_id VARCHAR(255);
                ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS provider_customer_id VARCHAR(255);
                ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS update_payment_method_url TEXT;
                ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS customer_portal_url TEXT;

                ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider VARCHAR(50);
                ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider_order_id VARCHAR(255);
                ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider_subscription_id VARCHAR(255);
                ALTER TABLE payments ADD COLUMN IF NOT EXISTS checkout_id VARCHAR(255);
                ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider_customer_id VARCHAR(255);
                ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider_status VARCHAR(50);
                ALTER TABLE payments ADD COLUMN IF NOT EXISTS event_name VARCHAR(100);
            `).catch(() => { });

            await client.query(`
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
            `).catch(() => { });

            await client.query(`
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
            `).catch(() => { });

            await client.query(`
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
            `).catch(() => { });

            await client.query(`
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
            `).catch(() => { });

            await client.query(`
                UPDATE universities
                SET slug = COALESCE(NULLIF(slug, ''), lower(regexp_replace(key, '[^A-Za-z0-9]+', '-', 'g')))
                WHERE slug IS NULL OR slug = ''
            `).catch(() => { });
        } else {
            console.warn('schema-v2.sql not found, skipping migration.');
        }
    } catch (err) {
        console.error('Migration failed:', err);
        throw err;
    } finally {
        await client.query('SELECT pg_advisory_unlock($1)', [advisoryLockId]).catch(() => { });
        client.release();
    }
}

async function closePool() {
    await pool.end();
}

module.exports = {
    query,
    pool,
    migrateV2,
    closePool
};
