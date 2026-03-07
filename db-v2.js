const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { config } = require('./config');

const pool = new Pool({
    connectionString: config.databaseUrl,
    ssl: config.isProduction ? { rejectUnauthorized: false } : false,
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

async function migrateV2() {
    const client = await pool.connect();
    const advisoryLockId = 82146123;

    try {
        console.log('Starting PostgreSQL migration...');
        await client.query('SELECT pg_advisory_lock($1)', [advisoryLockId]);

        const schemaPath = path.join(__dirname, 'schema-v2.sql');
        if (fs.existsSync(schemaPath)) {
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
                ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS auto_renew BOOLEAN DEFAULT true;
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
