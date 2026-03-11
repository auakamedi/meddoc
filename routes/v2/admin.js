const express = require('express');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');
const router = express.Router();
const { authMiddleware, adminMiddleware } = require('../../middleware/v2/auth');
const { query, pool } = require('../../db-v2');
const { UNIVERSITY_SEED_CONFIG } = require('../../scraper/constants');
const { createBackup, listBackups, restoreBackup, BACKUP_KEEP_COUNT } = require('../../services/backup');
const {
    LOG_FILE,
    ERR_FILE,
    getJobState,
    isProcessRunning,
    startManagedScraper,
    stopManagedScraper,
    readLogTail,
    clearLogs,
    clearJobState
} = require('../../scraper/admin-runner');

router.use(authMiddleware, adminMiddleware);

function parsePage(v, fallback) {
    const n = parseInt(v, 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

function ensureUploadsDir() {
    const uploadsDir = process.env.UPLOADS_DIR
        ? path.resolve(process.env.UPLOADS_DIR)
        : path.join(__dirname, '..', '..', 'public', 'uploads');
    if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
    return uploadsDir;
}

function dataUrlToBuffer(input) {
    const str = String(input || '');
    const m = str.match(/^data:([a-zA-Z0-9/+.-]+);base64,(.+)$/);
    if (!m) return null;
    return { mime: m[1], buffer: Buffer.from(m[2], 'base64') };
}

async function setSetting(key, value) {
    await query(`
        INSERT INTO settings (key, value, updated_at)
        VALUES ($1, $2, NOW())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
    `, [key, String(value)]);
}

async function verifyAdminCredentials(client, adminId, email, password) {
    if (!email || !password) {
        const err = new Error('MISSING_ADMIN_CREDENTIALS');
        err.code = 'MISSING_ADMIN_CREDENTIALS';
        throw err;
    }

    const adminResult = await client.query(
        'SELECT id, email, password_hash FROM users WHERE id = $1 AND role = $2',
        [adminId, 'admin']
    );

    if (!adminResult.rows.length) {
        const err = new Error('ADMIN_NOT_FOUND');
        err.code = 'ADMIN_NOT_FOUND';
        throw err;
    }

    const admin = adminResult.rows[0];
    const normalizedEmail = String(email).trim().toLowerCase();
    const currentEmail = String(admin.email || '').trim().toLowerCase();
    const passwordOk = await bcrypt.compare(String(password), admin.password_hash || '');

    if (normalizedEmail !== currentEmail || !passwordOk) {
        const err = new Error('INVALID_ADMIN_CREDENTIALS');
        err.code = 'INVALID_ADMIN_CREDENTIALS';
        throw err;
    }

    return admin;
}

function normalizePlan(value) {
    return String(value || 'free').toLowerCase() === 'premium' ? 'premium' : 'free';
}

async function getPremiumPlanId(client) {
    const result = await client.query(`
        SELECT id
        FROM subscription_plans
        WHERE is_active = true
        ORDER BY
            CASE WHEN LOWER(name) = 'premium' THEN 0 ELSE 1 END,
            monthly_price DESC,
            created_at ASC
        LIMIT 1
    `);
    return result.rows[0]?.id || null;
}

async function syncUserPlanWithClient(client, userId, planInput) {
    const plan = normalizePlan(planInput);

    await client.query(`
        UPDATE subscriptions
        SET status = 'expired'
        WHERE user_id = $1 AND status = 'active'
    `, [userId]);

    // Legacy/optional columns may not exist in every deployed schema.
    await client.query(`
        UPDATE subscriptions
        SET auto_renew = false,
            cancelled_at = COALESCE(cancelled_at, NOW())
        WHERE user_id = $1 AND status <> 'active'
    `, [userId]).catch(() => { });

    await client.query(`
        UPDATE user_subscriptions
        SET status = 'expired'
        WHERE user_id = $1 AND status = 'active'
    `, [userId]);

    if (plan === 'premium') {
        const premiumPlanId = await getPremiumPlanId(client);
        if (!premiumPlanId) {
            const err = new Error('PREMIUM_PLAN_NOT_FOUND');
            err.code = 'PREMIUM_PLAN_NOT_FOUND';
            throw err;
        }

        await client.query(`
            INSERT INTO subscriptions (user_id, plan, status, start_date, end_date)
            VALUES ($1, 'premium', 'active', NOW(), NOW() + INTERVAL '1 month')
        `, [userId]);

        await client.query(`
            UPDATE subscriptions
            SET auto_renew = false,
                cancelled_at = NULL
            WHERE id IN (
                SELECT id
                FROM subscriptions
                WHERE user_id = $1 AND status = 'active'
                ORDER BY created_at DESC
                LIMIT 1
            )
        `, [userId]).catch(() => { });

        await client.query(`
            INSERT INTO user_subscriptions (user_id, plan_id, status, starts_at, expires_at)
            VALUES ($1, $2, 'active', NOW(), NOW() + INTERVAL '1 month')
        `, [userId, premiumPlanId]);
    }
}

async function getEffectivePlan(client, userId) {
    const result = await client.query(`
        SELECT
            EXISTS(
                SELECT 1
                FROM subscriptions
                WHERE user_id = $1 AND status = 'active' AND end_date > NOW()
            ) AS has_legacy,
            EXISTS(
                SELECT 1
                FROM user_subscriptions
                WHERE user_id = $1 AND status = 'active' AND expires_at > NOW()
            ) AS has_v2
    `, [userId]);

    const row = result.rows[0] || {};
    return (row.has_legacy || row.has_v2) ? 'premium' : 'free';
}

// DASHBOARD
router.get('/dashboard/metrics', async (req, res) => {
    try {
        const [totalUsers, activePremium, todayRegs, monthlyRevenue, totalQuestions, totalExams, unreadMessages] = await Promise.all([
            query('SELECT COUNT(*)::int AS count FROM users'),
            query("SELECT COUNT(*)::int AS count FROM subscriptions WHERE status = 'active' AND end_date > NOW()"),
            query("SELECT COUNT(*)::int AS count FROM users WHERE created_at >= CURRENT_DATE"),
            query("SELECT COALESCE(SUM(CAST(paid_price AS DECIMAL)), 0) AS rev FROM payments WHERE status = 'SUCCESS' AND created_at >= date_trunc('month', NOW())"),
            query('SELECT COUNT(*)::int AS count FROM questions'),
            query('SELECT COUNT(*)::int AS count FROM exams'),
            query("SELECT COUNT(*)::int AS count FROM contact_messages WHERE status = 'unread'")
        ]);

        res.json({
            totalUsers: totalUsers.rows[0].count,
            activePremium: activePremium.rows[0].count,
            todayRegistrations: todayRegs.rows[0].count,
            monthlyRevenue: Number(monthlyRevenue.rows[0].rev || 0),
            totalQuestions: totalQuestions.rows[0].count,
            totalExams: totalExams.rows[0].count,
            unreadMessages: unreadMessages.rows[0].count
        });
    } catch (err) {
        console.error('Admin metrics error:', err);
        res.status(500).json({ error: 'Metrikler al\u0131namad\u0131.' });
    }
});

// USERS
router.get('/users', async (req, res) => {
    try {
        const page = parsePage(req.query.page, 1);
        const limit = parsePage(req.query.limit, 50);
        const offset = (page - 1) * limit;
        const search = String(req.query.search || '').trim();

        let where = '';
        const params = [];
        if (search) {
            params.push(`%${search}%`);
            where = `WHERE (u.email ILIKE $${params.length} OR u.first_name ILIKE $${params.length} OR u.last_name ILIKE $${params.length})`;
        }
        params.push(limit, offset);

        const usersSql = `
            SELECT
                u.id, u.email, u.first_name, u.last_name, u.role, u.is_active, u.created_at, u.last_login,
                uni.name AS university_name,
                dep.name AS department_name,
                CASE WHEN s_legacy.id IS NOT NULL OR s_v2.id IS NOT NULL THEN 'premium' ELSE 'free' END AS plan,
                u.university_id,
                u.department_id
            FROM users u
            LEFT JOIN universities uni ON uni.id = u.university_id
            LEFT JOIN departments dep ON dep.id = u.department_id
            LEFT JOIN LATERAL (
                SELECT id FROM subscriptions
                WHERE user_id = u.id AND status = 'active' AND end_date > NOW()
                ORDER BY end_date DESC
                LIMIT 1
            ) s_legacy ON true
            LEFT JOIN LATERAL (
                SELECT id FROM user_subscriptions
                WHERE user_id = u.id AND status = 'active' AND expires_at > NOW()
                ORDER BY expires_at DESC
                LIMIT 1
            ) s_v2 ON true
            ${where}
            ORDER BY u.created_at DESC
            LIMIT $${params.length - 1} OFFSET $${params.length}
        `;
        const countSql = `SELECT COUNT(*)::int AS count FROM users u ${where}`;

        const [usersResult, countResult] = await Promise.all([
            query(usersSql, params),
            query(countSql, search ? [params[0]] : [])
        ]);

        res.json({
            data: usersResult.rows,
            total: countResult.rows[0].count,
            page,
            totalPages: Math.max(1, Math.ceil(countResult.rows[0].count / limit))
        });
    } catch (err) {
        console.error('Admin users list error:', err);
        res.status(500).json({ error: 'Kullan\u0131c\u0131lar listelenemedi.' });
    }
});

router.get('/universities', async (req, res) => {
    try {
        const result = await query('SELECT id, name FROM universities ORDER BY name');
        res.json(result.rows);
    } catch (err) {
        console.error('Universities error:', err);
        res.status(500).json({ error: '\u00dcniversiteler al\u0131namad\u0131.' });
    }
});

router.get('/departments', async (req, res) => {
    try {
        const universityId = req.query.university_id;
        if (!universityId) return res.json([]);
        const result = await query('SELECT id, name FROM departments WHERE university_id = $1 ORDER BY name', [universityId]);
        res.json(result.rows);
    } catch (err) {
        console.error('Departments error:', err);
        res.status(500).json({ error: 'B\u00f6l\u00fcmler al\u0131namad\u0131.' });
    }
});

router.post('/users', async (req, res) => {
    const client = await pool.connect();
    try {
        const {
            email, password, first_name, last_name, plan = 'free',
            university_id = null, department_id = null
        } = req.body || {};

        if (!email || !password || !first_name || !last_name) {
            return res.status(400).json({ error: 'E-posta, \u015fifre, ad ve soyad zorunludur.' });
        }
        if (String(password).length < 6) {
            return res.status(400).json({ error: '\u015eifre en az 6 karakter olmal\u0131d\u0131r.' });
        }

        await client.query('BEGIN');

        const exists = await client.query('SELECT id FROM users WHERE email = $1', [email]);
        if (exists.rows.length > 0) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'Bu e-posta zaten kay\u0131tl\u0131.' });
        }

        const hash = await bcrypt.hash(password, 10);
        const inserted = await client.query(`
            INSERT INTO users (email, password_hash, first_name, last_name, role, university_id, department_id, is_active)
            VALUES ($1, $2, $3, $4, 'user', $5, $6, true)
            RETURNING id
        `, [email, hash, first_name, last_name, university_id || null, department_id || null]);

        await syncUserPlanWithClient(client, inserted.rows[0].id, plan);
        const effectivePlan = await getEffectivePlan(client, inserted.rows[0].id);
        await client.query('COMMIT');

        res.status(201).json({ success: true, id: inserted.rows[0].id, effective_plan: effectivePlan });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => { });
        console.error('Create user error:', err);
        if (err.code === 'PREMIUM_PLAN_NOT_FOUND') {
            return res.status(400).json({ error: 'Aktif bir premium plan bulunamad\u0131. \u00d6nce planlar ekran\u0131ndan premium plan\u0131 aktif edin.' });
        }
        res.status(500).json({ error: 'Kullan\u0131c\u0131 olu\u015fturulamad\u0131.' });
    } finally {
        client.release();
    }
});

router.put('/users/:id', async (req, res) => {
    const client = await pool.connect();
    try {
        const id = req.params.id;
        const {
            email, first_name, last_name, plan, university_id, department_id, is_active
        } = req.body || {};

        await client.query('BEGIN');

        await client.query(`
            UPDATE users
            SET email = COALESCE($2, email),
                first_name = COALESCE($3, first_name),
                last_name = COALESCE($4, last_name),
                university_id = $5,
                department_id = $6,
                is_active = COALESCE($7, is_active)
            WHERE id = $1
        `, [id, email || null, first_name || null, last_name || null, university_id || null, department_id || null, is_active]);

        if (plan !== undefined) {
            await syncUserPlanWithClient(client, id, plan);
        }

        const effectivePlan = await getEffectivePlan(client, id);
        await client.query('COMMIT');
        res.json({ success: true, effective_plan: effectivePlan });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => { });
        console.error('Update user error:', err);
        if (err.code === 'PREMIUM_PLAN_NOT_FOUND') {
            return res.status(400).json({ error: 'Aktif bir premium plan bulunamad\u0131. \u00d6nce planlar ekran\u0131ndan premium plan\u0131 aktif edin.' });
        }
        res.status(500).json({ error: 'Kullanici guncellenemedi.' });
    } finally {
        client.release();
    }
});
router.put('/users/:id/toggle-status', async (req, res) => {
    try {
        await query('UPDATE users SET is_active = NOT is_active WHERE id = $1', [req.params.id]);
        res.json({ success: true });
    } catch (err) {
        console.error('Toggle user status error:', err);
        res.status(500).json({ error: 'Kullanici guncellenemedi.' });
    }
});

router.put('/users/:id/reset-password', async (req, res) => {
    try {
        const { new_password } = req.body || {};
        if (!new_password || String(new_password).length < 6) {
            return res.status(400).json({ error: 'Yeni sifre en az 6 karakter olmalidir.' });
        }
        const hash = await bcrypt.hash(new_password, 10);
        await query('UPDATE users SET password_hash = $2 WHERE id = $1', [req.params.id, hash]);
        res.json({ success: true });
    } catch (err) {
        console.error('Reset password error:', err);
        res.status(500).json({ error: 'Sifre sifirlanamadi.' });
    }
});

router.delete('/users/:id', async (req, res) => {
    try {
        await query('DELETE FROM users WHERE id = $1', [req.params.id]);
        res.json({ success: true });
    } catch (err) {
        console.error('Delete user error:', err);
        res.status(500).json({ error: 'Kullanici silinemedi.' });
    }
});

// PLANS
router.get('/plans', async (req, res) => {
    try {
        const result = await query('SELECT id, name, monthly_price, daily_free_minutes, is_active FROM subscription_plans ORDER BY created_at DESC');
        res.json(result.rows);
    } catch (err) {
        console.error('Plans list error:', err);
        res.status(500).json({ error: 'Planlar alinamadi.' });
    }
});

router.post('/plans', async (req, res) => {
    try {
        const { name, monthly_price, daily_free_minutes = 10, is_active = true } = req.body || {};
        if (!name || monthly_price === undefined) {
            return res.status(400).json({ error: 'Plan adi ve aylik ucret zorunludur.' });
        }
        const ins = await query(`
            INSERT INTO subscription_plans (name, monthly_price, daily_free_minutes, is_active)
            VALUES ($1, $2, $3, $4)
            RETURNING id, name, monthly_price, daily_free_minutes, is_active
        `, [name, monthly_price, daily_free_minutes, !!is_active]);

        if (is_active) {
            await setSetting('monthly_price', monthly_price);
        }
        res.status(201).json(ins.rows[0]);
    } catch (err) {
        console.error('Create plan error:', err);
        res.status(500).json({ error: 'Plan olusturulamadi.' });
    }
});

router.put('/plans/:id', async (req, res) => {
    try {
        const id = req.params.id;
        const { name, monthly_price, daily_free_minutes, is_active } = req.body || {};

        const updated = await query(`
            UPDATE subscription_plans
            SET name = COALESCE($2, name),
                monthly_price = COALESCE($3, monthly_price),
                daily_free_minutes = COALESCE($4, daily_free_minutes),
                is_active = COALESCE($5, is_active)
            WHERE id = $1
            RETURNING id, name, monthly_price, daily_free_minutes, is_active
        `, [id, name || null, monthly_price, daily_free_minutes, is_active]);

        if (updated.rows.length === 0) {
            return res.status(404).json({ error: 'Plan bulunamadi.' });
        }

        if (updated.rows[0].is_active && updated.rows[0].monthly_price !== undefined) {
            await setSetting('monthly_price', updated.rows[0].monthly_price);
        }

        res.json(updated.rows[0]);
    } catch (err) {
        console.error('Update plan error:', err);
        res.status(500).json({ error: 'Plan guncellenemedi.' });
    }
});

// SUBSCRIPTIONS
router.get('/subscriptions', async (req, res) => {
    try {
        const page = parsePage(req.query.page, 1);
        const limit = parsePage(req.query.limit, 50);
        const offset = (page - 1) * limit;

        const [list, count] = await Promise.all([
            query(`
                SELECT
                    s.id, s.user_id, s.plan, s.status, s.start_date, s.end_date, s.created_at,
                    u.first_name, u.last_name, u.email
                FROM subscriptions s
                JOIN users u ON u.id = s.user_id
                ORDER BY s.created_at DESC
                LIMIT $1 OFFSET $2
            `, [limit, offset]),
            query('SELECT COUNT(*)::int AS count FROM subscriptions')
        ]);

        res.json({
            data: list.rows,
            total: count.rows[0].count,
            page,
            totalPages: Math.max(1, Math.ceil(count.rows[0].count / limit))
        });
    } catch (err) {
        console.error('Subscriptions list error:', err);
        res.status(500).json({ error: 'Abonelikler alinamadi.' });
    }
});

router.put('/subscriptions/:id', async (req, res) => {
    try {
        const id = req.params.id;
        const { status, end_date } = req.body || {};
        await query(`
            UPDATE subscriptions
            SET status = COALESCE($2, status),
                end_date = COALESCE($3, end_date)
            WHERE id = $1
        `, [id, status || null, end_date || null]);
        res.json({ success: true });
    } catch (err) {
        console.error('Update subscription error:', err);
        res.status(500).json({ error: 'Abonelik guncellenemedi.' });
    }
});

// SETTINGS (site-integrated)
router.get('/settings', async (req, res) => {
    try {
        const result = await query("SELECT key, value FROM settings");
        const settings = {};
        result.rows.forEach(r => { settings[r.key] = r.value; });
        res.json(settings);
    } catch (err) {
        console.error('Settings read error:', err);
        res.status(500).json({ error: 'Ayarlar alinamadi.' });
    }
});

router.put('/settings', async (req, res) => {
    try {
        const payload = req.body || {};
        const keys = Object.keys(payload);
        for (const key of keys) {
            await setSetting(key, payload[key]);
        }
        res.json({ success: true, message: 'Ayarlar guncellendi.' });
    } catch (err) {
        console.error('Settings update error:', err);
        res.status(500).json({ error: 'Ayarlar guncellenemedi.' });
    }
});

router.get('/profile', async (req, res) => {
    try {
        const adminId = req.user.id || req.user.userId;
        const result = await query('SELECT id, email, first_name, last_name, role FROM users WHERE id = $1', [adminId]);
        if (!result.rows.length) return res.status(404).json({ error: 'Admin bulunamadi.' });
        res.json(result.rows[0]);
    } catch (err) {
        console.error('Get admin profile error:', err);
        res.status(500).json({ error: 'Admin profili alinamadi.' });
    }
});

router.put('/profile', async (req, res) => {
    try {
        const adminId = req.user.id || req.user.userId;
        const { email, first_name, last_name, current_password, new_password } = req.body || {};
        const current = await query('SELECT id, email, password_hash FROM users WHERE id = $1', [adminId]);
        if (!current.rows.length) return res.status(404).json({ error: 'Admin bulunamadi.' });
        const admin = current.rows[0];

        if (email && email !== admin.email) {
            const exists = await query('SELECT id FROM users WHERE email = $1 AND id <> $2', [email, adminId]);
            if (exists.rows.length > 0) return res.status(409).json({ error: 'Bu e-posta zaten kullanimda.' });
        }

        if (new_password) {
            if (!current_password) return res.status(400).json({ error: 'Mevcut sifre zorunludur.' });
            const ok = await bcrypt.compare(current_password, admin.password_hash);
            if (!ok) return res.status(400).json({ error: 'Mevcut sifre hatali.' });
            return res.status(400).json({ error: 'Yeni sifre en az 6 karakter olmalidir.' });
            const newHash = await bcrypt.hash(new_password, 10);
            await query('UPDATE users SET password_hash = $2 WHERE id = $1', [adminId, newHash]);
        }

        await query(`
            UPDATE users
            SET email = COALESCE($2, email),
                first_name = COALESCE($3, first_name),
                last_name = COALESCE($4, last_name)
            WHERE id = $1
        `, [adminId, email || null, first_name || null, last_name || null]);

        const updated = await query('SELECT id, email, first_name, last_name, role FROM users WHERE id = $1', [adminId]);
        res.json({ success: true, user: updated.rows[0] });
    } catch (err) {
        console.error('Update admin profile error:', err);
        res.status(500).json({ error: 'Admin profili guncellenemedi.' });
    }
});

router.get('/branding', async (req, res) => {
    try {
        const result = await query("SELECT key, value FROM settings WHERE key IN ('site_logo_url', 'site_favicon_url')");
        const branding = { site_logo_url: '', site_favicon_url: '' };
        result.rows.forEach(r => { branding[r.key] = r.value; });
        res.json(branding);
    } catch (err) {
        console.error('Get branding error:', err);
        res.status(500).json({ error: 'Marka ayarlari alinamadi.' });
    }
});

router.put('/branding', async (req, res) => {
    try {
        const { site_logo_url, site_favicon_url } = req.body || {};
        if (site_logo_url !== undefined) await setSetting('site_logo_url', site_logo_url || '');
        if (site_favicon_url !== undefined) await setSetting('site_favicon_url', site_favicon_url || '');
        res.json({ success: true });
    } catch (err) {
        console.error('Update branding error:', err);
        res.status(500).json({ error: 'Marka ayarlari guncellenemedi.' });
    }
});

router.post('/branding/upload', async (req, res) => {
    try {
        const { type, file_name, file_data } = req.body || {};
        if (!type || !['logo', 'favicon'].includes(type)) {
            return res.status(400).json({ error: 'Dosya turu gecersiz.' });
        }
        const parsed = dataUrlToBuffer(file_data);
        if (!parsed) return res.status(400).json({ error: 'Dosya verisi gecersiz.' });

        const uploadsDir = ensureUploadsDir();
        const safeExt = path.extname(String(file_name || '')).replace(/[^a-zA-Z0-9.]/g, '').toLowerCase();
        const ext = safeExt || (parsed.mime.includes('png') ? '.png' : parsed.mime.includes('svg') ? '.svg' : '.bin');
        const outName = `${type}-${Date.now()}${ext}`;
        const outPath = path.join(uploadsDir, outName);
        fs.writeFileSync(outPath, parsed.buffer);

        const publicUrl = `/uploads/${outName}`;
        if (type === 'logo') await setSetting('site_logo_url', publicUrl);
        if (type === 'favicon') await setSetting('site_favicon_url', publicUrl);

        res.json({ success: true, url: publicUrl });
    } catch (err) {
        console.error('Branding upload error:', err);
        res.status(500).json({ error: 'Dosya yuklenemedi.' });
    }
});

// MESSAGES
router.get('/messages', async (req, res) => {
    try {
        const page = parsePage(req.query.page, 1);
        const limit = parsePage(req.query.limit, 50);
        const offset = (page - 1) * limit;

        const msgs = await query('SELECT * FROM contact_messages ORDER BY created_at DESC LIMIT $1 OFFSET $2', [limit, offset]);
        const totalRes = await query('SELECT COUNT(*)::int AS count FROM contact_messages');

        res.json({
            messages: msgs.rows,
            total: totalRes.rows[0].count,
            page,
            totalPages: Math.max(1, Math.ceil(totalRes.rows[0].count / limit))
        });
    } catch (err) {
        console.error('Messages list error:', err);
        res.status(500).json({ error: 'Mesajlar alinamadi.' });
    }
});

router.put('/messages/:id/status', async (req, res) => {
    try {
        const { status } = req.body || {};
        await query('UPDATE contact_messages SET status = $2 WHERE id = $1', [req.params.id, status || 'read']);
        res.json({ success: true });
    } catch (err) {
        console.error('Message status update error:', err);
        res.status(500).json({ error: 'Mesaj durumu guncellenemedi.' });
    }
});

router.put('/messages/:id/reply', async (req, res) => {
    try {
        const { reply } = req.body || {};
        if (!reply || !String(reply).trim()) {
            return res.status(400).json({ error: 'Yanit metni bos olamaz.' });
        }
        await query(`
            UPDATE contact_messages
            SET admin_reply = $2, status = 'replied'
            WHERE id = $1
        `, [req.params.id, String(reply).trim()]);
        res.json({ success: true });
    } catch (err) {
        console.error('Message reply error:', err);
        res.status(500).json({ error: 'Mesaj yanitlanamadi.' });
    }
});

router.delete('/messages/:id', async (req, res) => {
    try {
        await query('DELETE FROM contact_messages WHERE id = $1', [req.params.id]);
        res.json({ success: true });
    } catch (err) {
        console.error('Delete message error:', err);
        res.status(500).json({ error: 'Mesaj silinemedi.' });
    }
});

// SCRAPER
router.get('/data/stats', async (req, res) => {
    try {
        const [u, d, c, e, q] = await Promise.all([
            query('SELECT COUNT(*)::int AS count FROM universities'),
            query('SELECT COUNT(*)::int AS count FROM departments'),
            query('SELECT COUNT(*)::int AS count FROM courses'),
            query('SELECT COUNT(*)::int AS count FROM exams'),
            query('SELECT COUNT(*)::int AS count FROM questions')
        ]);
        res.json({
            universities: u.rows[0].count,
            departments: d.rows[0].count,
            courses: c.rows[0].count,
            exams: e.rows[0].count,
            questions: q.rows[0].count
        });
    } catch (err) {
        console.error('Data stats error:', err);
        res.status(500).json({ error: 'Istatistikler alinamadi.' });
    }
});

router.get('/scraper/config', async (req, res) => {
    try {
        const universities = await query(`
            SELECT key, name
            FROM universities
            WHERE key IS NOT NULL AND key <> ''
            ORDER BY name
        `).catch(() => ({ rows: [] }));
        const configuredUniversities = UNIVERSITY_SEED_CONFIG.map((item) => ({
            key: item.key,
            label: item.name
        }));
        const mergedUniversities = [...configuredUniversities];
        for (const row of universities.rows) {
            if (!mergedUniversities.some((item) => item.key === row.key)) {
                mergedUniversities.push({ key: row.key, label: row.name });
            }
        }
        const job = getJobState();
        res.json({
            disabled: false,
            universities: [
                { key: 'ALL', label: 'Tum Universiteler' },
                ...mergedUniversities
            ],
            has_running_job: Boolean(job && isProcessRunning(job.pid)),
            runtime: {
                log_file: LOG_FILE,
                err_file: ERR_FILE
            }
        });
    } catch (err) {
        console.error('Scraper config error:', err);
        res.status(500).json({ error: 'Scraper ayarlari alinamadi.' });
    }
});

router.get('/scraper/summary', async (req, res) => {
    try {
        const [u, d, c, e, q, runs, issues] = await Promise.all([
            query('SELECT COUNT(*)::int AS count FROM universities'),
            query('SELECT COUNT(*)::int AS count FROM departments'),
            query('SELECT COUNT(*)::int AS count FROM courses'),
            query('SELECT COUNT(*)::int AS count FROM exams'),
            query('SELECT COUNT(*)::int AS count FROM questions'),
            query(`
                SELECT id, mode, status, started_at, finished_at, summary, error_message
                FROM scrape_runs
                ORDER BY started_at DESC
                LIMIT 1
            `),
            query('SELECT COUNT(*)::int AS count FROM scrape_issues')
        ]);
        const job = getJobState();
        const latestRun = runs.rows[0] || null;
        res.json({
            tracked_universities: u.rows[0].count,
            tracked_departments: d.rows[0].count,
            tracked_courses: c.rows[0].count,
            tracked_exams: e.rows[0].count,
            tracked_questions: q.rows[0].count,
            total_issues: issues.rows[0].count,
            has_running_job: Boolean(job && isProcessRunning(job.pid)),
            active_job: job && isProcessRunning(job.pid) ? job : null,
            latest_run: latestRun
        });
    } catch (err) {
        console.error('Scraper summary error:', err);
        res.status(500).json({ error: 'Scraper ozeti alinamadi.' });
    }
});

router.get('/scraper/logs', async (req, res) => {
    try {
        const limit = Math.min(parsePage(req.query.limit, 200), 500);
        res.json({
            stdout: readLogTail(LOG_FILE, limit),
            stderr: readLogTail(ERR_FILE, limit)
        });
    } catch (err) {
        console.error('Scraper logs error:', err);
        res.status(500).json({ error: 'Scraper loglari alinamadi.' });
    }
});

router.get('/scraper/jobs', async (req, res) => {
    try {
        const runs = await query(`
            SELECT id, source_name, mode, status, started_at, finished_at, summary, error_message
            FROM scrape_runs
            ORDER BY started_at DESC
            LIMIT 20
        `);
        const job = getJobState();
        res.json({
            active_job: job && isProcessRunning(job.pid) ? job : null,
            jobs: runs.rows
        });
    } catch (err) {
        console.error('Scraper jobs error:', err);
        res.status(500).json({ error: 'Scraper isleri alinamadi.' });
    }
});

router.post('/scraper/start', async (req, res) => {
    try {
        const { mode = 'incremental', university_key = 'ALL', rebuild_seeds = false, force_exams = false } = req.body || {};
        const job = startManagedScraper({
            mode,
            universityKey: university_key,
            rebuildSeeds: Boolean(rebuild_seeds),
            forceExams: Boolean(force_exams)
        });
        res.json({ success: true, job });
    } catch (err) {
        if (err.code === 'SCRAPER_ALREADY_RUNNING') {
            return res.status(409).json({ error: 'Aktif bir scraper isi zaten calisiyor.' });
        }
        console.error('Scraper start error:', err);
        res.status(500).json({ error: 'Scraper baslatilamadi.' });
    }
});

router.post('/scraper/stop', async (req, res) => {
    try {
        const result = stopManagedScraper();
        const latestRun = await query(`
            SELECT id
            FROM scrape_runs
            WHERE status = 'running'
            ORDER BY started_at DESC
            LIMIT 1
        `).catch(() => ({ rows: [] }));

        if (latestRun.rows[0]) {
            await query(`
                UPDATE scrape_runs
                SET status = 'cancelled', finished_at = NOW(), error_message = 'Admin panelden durduruldu.'
                WHERE id = $1
            `, [latestRun.rows[0].id]).catch(() => {});
        }

        res.json({ success: true, ...result });
    } catch (err) {
        console.error('Scraper stop error:', err);
        res.status(500).json({ error: 'Scraper durdurulamadi.' });
    }
});

router.post('/scraper/logs/clear', async (req, res) => {
    try {
        clearLogs();
        res.json({ success: true });
    } catch (err) {
        console.error('Scraper clear logs error:', err);
        res.status(500).json({ error: 'Scraper loglari temizlenemedi.' });
    }
});

router.post('/scraper/clear', async (req, res) => {
    const client = await pool.connect();
    try {
        const adminId = req.user.id || req.user.userId;
        const { email, password } = req.body || {};
        await verifyAdminCredentials(client, adminId, email, password);

        await client.query('BEGIN');
        await client.query('DELETE FROM scrape_issues');
        await client.query('DELETE FROM scrape_runs');
        await client.query('DELETE FROM questions');
        await client.query('DELETE FROM exams');
        await client.query('DELETE FROM courses');
        await client.query('DELETE FROM departments');
        await client.query('DELETE FROM universities');
        await client.query('COMMIT');
        clearLogs();
        clearJobState();
        res.json({ success: true });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Scraper clear data error:', err);
        if (err.code === 'MISSING_ADMIN_CREDENTIALS') {
            return res.status(400).json({ error: 'Temizleme icin e-posta ve sifre zorunludur.' });
        }
        if (err.code === 'ADMIN_NOT_FOUND' || err.code === 'INVALID_ADMIN_CREDENTIALS') {
            return res.status(403).json({ error: 'Giris bilgileri dogrulanamadi.' });
        }
        res.status(500).json({ error: 'Scraper verileri temizlenemedi.' });
    } finally {
        client.release();
    }
});

router.get('/backups', async (req, res) => {
    try {
        const backups = await listBackups();
        res.json({
            retention_count: BACKUP_KEEP_COUNT,
            schedule: 'Her gun 00:00',
            backups: backups.map((item) => ({
                id: item.id,
                trigger: item.trigger,
                created_at: item.created_at,
                table_counts: item.table_counts,
                uploads: item.uploads
            }))
        });
    } catch (err) {
        console.error('Backup list error:', err);
        res.status(500).json({ error: 'Yedekler alinamadi.' });
    }
});

router.post('/backups/create', async (req, res) => {
    try {
        const backup = await createBackup({ trigger: 'manual' });
        res.json({ success: true, backup });
    } catch (err) {
        console.error('Backup create error:', err);
        res.status(500).json({ error: 'Yedek olusturulamadi.' });
    }
});

router.post('/backups/restore', async (req, res) => {
    const client = await pool.connect();
    try {
        const adminId = req.user.id || req.user.userId;
        const { backup_id, email, password } = req.body || {};

        if (!backup_id) {
            return res.status(400).json({ error: 'Geri yuklenecek yedek secilmelidir.' });
        }

        await verifyAdminCredentials(client, adminId, email, password);
        const restored = await restoreBackup(backup_id);
        res.json({ success: true, backup: restored });
    } catch (err) {
        console.error('Backup restore error:', err);
        if (err.code === 'MISSING_ADMIN_CREDENTIALS') {
            return res.status(400).json({ error: 'Geri yukleme icin e-posta ve sifre zorunludur.' });
        }
        if (err.code === 'ADMIN_NOT_FOUND' || err.code === 'INVALID_ADMIN_CREDENTIALS') {
            return res.status(403).json({ error: 'Giris bilgileri dogrulanamadi.' });
        }
        if (err.code === 'BACKUP_NOT_FOUND' || err.code === 'BACKUP_DATABASE_NOT_FOUND') {
            return res.status(404).json({ error: 'Yedek bulunamadi.' });
        }
        res.status(500).json({ error: 'Yedek geri yuklenemedi.' });
    } finally {
        client.release();
    }
});
module.exports = router;






