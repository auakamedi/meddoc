const express = require('express');
const bcrypt = require('bcryptjs');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const router = express.Router();
const { authMiddleware, adminMiddleware } = require('../../middleware/v2/auth');
const { query, pool } = require('../../db-v2');
const { UNIVERSITY_CONFIG } = require('../../scraper/lolonolo');

router.use(authMiddleware, adminMiddleware);

const runningScrapeJobs = new Map();
const SCRAPER_SCRIPT_PATH = path.join(__dirname, '..', '..', 'scripts', 'run-lolonolo-scraper.js');
const SCRAPER_PROGRESS_PREFIX = '__SCRAPER_PROGRESS__';
const SCRAPER_SUMMARY_PREFIX = '__SCRAPER_SUMMARY__';

function getScraperUniversityOptions() {
    return [
        { key: 'ALL', label: 'Tum Universiteler' },
        ...Object.values(UNIVERSITY_CONFIG).map((item) => ({ key: item.key, label: item.name }))
    ];
}

async function createScraperLog(jobKey, forceFull) {
    const logData = {
        university_key: jobKey,
        force_full: !!forceFull,
        stage: 'queued',
        active: true,
        questions_saved: 0,
        questions_updated: 0,
        skipped_departments: 0,
        skipped_courses: 0,
        skipped_exams: 0,
        errors_count: 0
    };

    const result = await query(`
        INSERT INTO scraper_logs (status, duration_seconds, questions_added, log_data, created_at)
        VALUES ('running', 0, 0, $1::jsonb, NOW())
        RETURNING id
    `, [JSON.stringify(logData)]);

    return result.rows[0].id;
}

async function mergeScraperLogData(logId, payload, status = null, errorMessage = null) {
    const params = [logId, JSON.stringify(payload || {})];
    let sql = `
        UPDATE scraper_logs
        SET log_data = COALESCE(log_data, '{}'::jsonb) || $2::jsonb,
            duration_seconds = GREATEST(COALESCE(duration_seconds, 0), EXTRACT(EPOCH FROM (NOW() - created_at))::int),
            questions_added = COALESCE(($2::jsonb->>'questions_saved')::int, questions_added)
    `;

    if (status) {
        params.push(status);
        sql += `, status = $${params.length}`;
    }

    if (errorMessage !== null) {
        params.push(errorMessage);
        sql += `, error_message = $${params.length}`;
    }

    sql += ' WHERE id = $1';
    await query(sql, params);
}

function attachScraperProcessHandlers(jobKey, job) {
    const flushLine = async (line, isError = false) => {
        const trimmed = String(line || '').trim();
        if (!trimmed) return;

        try {
            if (trimmed.startsWith(SCRAPER_PROGRESS_PREFIX)) {
                const payload = JSON.parse(trimmed.slice(SCRAPER_PROGRESS_PREFIX.length));
                await mergeScraperLogData(job.logId, payload);
                job.lastProgress = payload;
                return;
            }

            if (trimmed.startsWith(SCRAPER_SUMMARY_PREFIX)) {
                job.summary = JSON.parse(trimmed.slice(SCRAPER_SUMMARY_PREFIX.length));
                return;
            }
        } catch (err) {
            job.lastError = `Progress parse error: ${err.message}`;
        }

        if (isError) {
            job.lastError = trimmed;
        } else {
            job.lastMessage = trimmed;
            mergeScraperLogData(job.logId, { last_message: trimmed }).catch(() => { });
        }
    };

    const attachStream = (stream, isError = false) => {
        let buffer = '';
        stream.on('data', (chunk) => {
            buffer += chunk.toString();
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() || '';
            lines.forEach((line) => flushLine(line, isError));
        });
        stream.on('end', () => {
            if (buffer.trim()) {
                flushLine(buffer, isError);
            }
        });
    };

    attachStream(job.child.stdout, false);
    attachStream(job.child.stderr, true);

    job.child.on('close', async (code) => {
        runningScrapeJobs.delete(jobKey);
        const summary = job.summary || {};
        const finalPayload = {
            university_key: jobKey,
            active: false,
            force_full: job.forceFull,
            stage: job.stopRequested ? 'stopped' : code === 0 ? 'completed' : 'error',
            questions_saved: summary.questionsInserted ?? job.lastProgress?.questions_saved ?? 0,
            questions_updated: summary.questionsUpdated ?? job.lastProgress?.questions_updated ?? 0,
            skipped_departments: summary.skippedDepartments ?? job.lastProgress?.skipped_departments ?? 0,
            skipped_courses: summary.skippedCourses ?? job.lastProgress?.skipped_courses ?? 0,
            skipped_exams: summary.skippedExams ?? job.lastProgress?.skipped_exams ?? 0,
            errors_count: Array.isArray(summary.errors) ? summary.errors.length : (job.lastProgress?.errors_count ?? 0),
            last_message: job.lastMessage || null,
            completed_at: new Date().toISOString()
        };

        const finalStatus = job.stopRequested ? 'error' : code === 0 ? 'success' : 'error';
        const finalError = job.stopRequested
            ? 'Islem admin panelinden durduruldu.'
            : code === 0
                ? null
                : (job.lastError || 'Scraper islemi hata ile sonlandi.');

        await mergeScraperLogData(job.logId, finalPayload, finalStatus, finalError).catch(() => { });
    });
}
function normalizeScrapeJobKey(value) {
    const normalized = String(value || 'ALL').trim().toUpperCase();
    return normalized || 'ALL';
}

async function reconcileOrphanScrapeLogs() {
    const runningLogs = await query(`
        SELECT id, COALESCE(log_data->>'university_key', 'ALL') AS university_key
        FROM scraper_logs
        WHERE status = 'running'
    `);

    for (const row of runningLogs.rows) {
        const jobKey = normalizeScrapeJobKey(row.university_key);
        if (runningScrapeJobs.has(jobKey)) continue;

        await query(`
            UPDATE scraper_logs
            SET status = 'error',
                duration_seconds = GREATEST(COALESCE(duration_seconds, 0), EXTRACT(EPOCH FROM (NOW() - created_at))::int),
                error_message = COALESCE(error_message, 'Islem yarida kaldi veya sunucu yeniden baslatildi.'),
                log_data = COALESCE(log_data, '{}'::jsonb) || $2::jsonb
            WHERE id = $1 AND status = 'running'
        `, [row.id, JSON.stringify({
            university_key: jobKey,
            stage: 'orphaned',
            active: false
        })]);
    }
}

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
        res.status(500).json({ error: 'Metrikler alÃƒÆ’ââ‚¬ÂÇšÂÂ±namadÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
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
        res.status(500).json({ error: 'KullanÃƒÆ’ââ‚¬ÂÇšÂÂ±cÃƒÆ’ââ‚¬ÂÇšÂÂ±lar listelenemedi.' });
    }
});

router.get('/universities', async (req, res) => {
    try {
        const result = await query('SELECT id, name FROM universities ORDER BY name');
        res.json(result.rows);
    } catch (err) {
        console.error('Universities error:', err);
        res.status(500).json({ error: 'ÃƒÆ’Ã†’Ç¦ââ‚¬Å“niversiteler alÃƒÆ’ââ‚¬ÂÇšÂÂ±namadÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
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
        res.status(500).json({ error: 'BÃƒÆ’Ã†’ÇšÂÂ¶lÃƒÆ’Ã†’ÇšÂÂ¼mler alÃƒÆ’ââ‚¬ÂÇšÂÂ±namadÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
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
            return res.status(400).json({ error: 'E-posta, ÃƒÆ’ââ‚¬Â¦Ç¦ÂÂ¸ifre, ad ve soyad zorunludur.' });
        }
        if (String(password).length < 6) {
            return res.status(400).json({ error: 'ÃƒÆ’ââ‚¬Â¦ÇšÂÂifre en az 6 karakter olmalÃƒÆ’ââ‚¬ÂÇšÂÂ±dÃƒÆ’ââ‚¬ÂÇšÂÂ±r.' });
        }

        await client.query('BEGIN');

        const exists = await client.query('SELECT id FROM users WHERE email = $1', [email]);
        if (exists.rows.length > 0) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'Bu e-posta zaten kayÃƒÆ’ââ‚¬ÂÇšÂÂ±tlÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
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
            return res.status(400).json({ error: 'Aktif bir premium plan bulunamadÇÂÂ±. ÃƒÆ’ââ‚¬“nce planlar ekranÇÂÂ±ndan premium planÇÂÂ± aktif edin.' });
        }
        res.status(500).json({ error: 'KullanÃƒÆ’ââ‚¬ÂÇšÂÂ±cÃƒÆ’ââ‚¬ÂÇšÂÂ± oluÃƒÆ’ââ‚¬Â¦Ç¦ÂÂ¸turulamadÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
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
            return res.status(400).json({ error: 'Aktif bir premium plan bulunamadÇÂÂ±. ÃƒÆ’ââ‚¬“nce planlar ekranÇÂÂ±ndan premium planÇÂÂ± aktif edin.' });
        }
        res.status(500).json({ error: 'KullanÃƒÆ’ââ‚¬ÂÇšÂÂ±cÃƒÆ’ââ‚¬ÂÇšÂÂ± gÃƒÆ’Ã†’ÇšÂÂ¼ncellenemedi.' });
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
        res.status(500).json({ error: 'KullanÃƒÆ’ââ‚¬ÂÇšÂÂ±cÃƒÆ’ââ‚¬ÂÇšÂÂ± durumu gÃƒÆ’Ã†’ÇšÂÂ¼ncellenemedi.' });
    }
});

router.put('/users/:id/reset-password', async (req, res) => {
    try {
        const { new_password } = req.body || {};
        if (!new_password || String(new_password).length < 6) {
            return res.status(400).json({ error: 'Yeni ÃƒÆ’ââ‚¬Â¦Ç¦ÂÂ¸ifre en az 6 karakter olmalÃƒÆ’ââ‚¬ÂÇšÂÂ±dÃƒÆ’ââ‚¬ÂÇšÂÂ±r.' });
        }
        const hash = await bcrypt.hash(new_password, 10);
        await query('UPDATE users SET password_hash = $2 WHERE id = $1', [req.params.id, hash]);
        res.json({ success: true });
    } catch (err) {
        console.error('Reset password error:', err);
        res.status(500).json({ error: 'ÃƒÆ’ââ‚¬Â¦ÇšÂÂifre sÃƒÆ’ââ‚¬ÂÇšÂÂ±fÃƒÆ’ââ‚¬ÂÇšÂÂ±rlanamadÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
    }
});

router.delete('/users/:id', async (req, res) => {
    try {
        await query('DELETE FROM users WHERE id = $1', [req.params.id]);
        res.json({ success: true });
    } catch (err) {
        console.error('Delete user error:', err);
        res.status(500).json({ error: 'KullanÃƒÆ’ââ‚¬ÂÇšÂÂ±cÃƒÆ’ââ‚¬ÂÇšÂÂ± silinemedi.' });
    }
});

// PLANS
router.get('/plans', async (req, res) => {
    try {
        const result = await query('SELECT id, name, monthly_price, daily_free_minutes, is_active FROM subscription_plans ORDER BY created_at DESC');
        res.json(result.rows);
    } catch (err) {
        console.error('Plans list error:', err);
        res.status(500).json({ error: 'Planlar alÃƒÆ’ââ‚¬ÂÇšÂÂ±namadÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
    }
});

router.post('/plans', async (req, res) => {
    try {
        const { name, monthly_price, daily_free_minutes = 10, is_active = true } = req.body || {};
        if (!name || monthly_price === undefined) {
            return res.status(400).json({ error: 'Plan adÃƒÆ’ââ‚¬ÂÇšÂÂ± ve aylÃƒÆ’ââ‚¬ÂÇšÂÂ±k ÃƒÆ’Ã†’ÇšÂÂ¼cret zorunludur.' });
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
        res.status(500).json({ error: 'Plan oluÃƒÆ’ââ‚¬Â¦Ç¦ÂÂ¸turulamadÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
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
            return res.status(404).json({ error: 'Plan bulunamadÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
        }

        if (updated.rows[0].is_active && updated.rows[0].monthly_price !== undefined) {
            await setSetting('monthly_price', updated.rows[0].monthly_price);
        }

        res.json(updated.rows[0]);
    } catch (err) {
        console.error('Update plan error:', err);
        res.status(500).json({ error: 'Plan gÃƒÆ’Ã†’ÇšÂÂ¼ncellenemedi.' });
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
        res.status(500).json({ error: 'Abonelikler alÃƒÆ’ââ‚¬ÂÇšÂÂ±namadÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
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
        res.status(500).json({ error: 'Abonelik gÃƒÆ’Ã†’ÇšÂÂ¼ncellenemedi.' });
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
        res.status(500).json({ error: 'Ayarlar alÃƒÆ’ââ‚¬ÂÇšÂÂ±namadÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
    }
});

router.put('/settings', async (req, res) => {
    try {
        const payload = req.body || {};
        const keys = Object.keys(payload);
        for (const key of keys) {
            await setSetting(key, payload[key]);
        }
        res.json({ success: true, message: 'Ayarlar gÃƒÆ’Ã†’ÇšÂÂ¼ncellendi.' });
    } catch (err) {
        console.error('Settings update error:', err);
        res.status(500).json({ error: 'Ayarlar gÃƒÆ’Ã†’ÇšÂÂ¼ncellenemedi.' });
    }
});

router.get('/profile', async (req, res) => {
    try {
        const adminId = req.user.id || req.user.userId;
        const result = await query('SELECT id, email, first_name, last_name, role FROM users WHERE id = $1', [adminId]);
        if (!result.rows.length) return res.status(404).json({ error: 'Admin bulunamadÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
        res.json(result.rows[0]);
    } catch (err) {
        console.error('Get admin profile error:', err);
        res.status(500).json({ error: 'Admin profili alÃƒÆ’ââ‚¬ÂÇšÂÂ±namadÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
    }
});

router.put('/profile', async (req, res) => {
    try {
        const adminId = req.user.id || req.user.userId;
        const { email, first_name, last_name, current_password, new_password } = req.body || {};
        const current = await query('SELECT id, email, password_hash FROM users WHERE id = $1', [adminId]);
        if (!current.rows.length) return res.status(404).json({ error: 'Admin bulunamadÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
        const admin = current.rows[0];

        if (email && email !== admin.email) {
            const exists = await query('SELECT id FROM users WHERE email = $1 AND id <> $2', [email, adminId]);
            if (exists.rows.length > 0) return res.status(409).json({ error: 'Bu e-posta zaten kullanÃƒÆ’ââ‚¬ÂÇšÂÂ±mda.' });
        }

        if (new_password) {
            if (!current_password) return res.status(400).json({ error: 'Mevcut ÃƒÆ’ââ‚¬Â¦Ç¦ÂÂ¸ifre zorunludur.' });
            const ok = await bcrypt.compare(current_password, admin.password_hash);
            if (!ok) return res.status(400).json({ error: 'Mevcut ÃƒÆ’ââ‚¬Â¦Ç¦ÂÂ¸ifre hatalÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
            if (String(new_password).length < 6) return res.status(400).json({ error: 'Yeni ÃƒÆ’ââ‚¬Â¦Ç¦ÂÂ¸ifre en az 6 karakter olmalÃƒÆ’ââ‚¬ÂÇšÂÂ±dÃƒÆ’ââ‚¬ÂÇšÂÂ±r.' });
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
        res.status(500).json({ error: 'Admin profili gÃƒÆ’Ã†’ÇšÂÂ¼ncellenemedi.' });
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
        res.status(500).json({ error: 'Marka ayarlarÃƒÆ’ââ‚¬ÂÇšÂÂ± alÃƒÆ’ââ‚¬ÂÇšÂÂ±namadÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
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
        res.status(500).json({ error: 'Marka ayarlarÃƒÆ’ââ‚¬ÂÇšÂÂ± gÃƒÆ’Ã†’ÇšÂÂ¼ncellenemedi.' });
    }
});

router.post('/branding/upload', async (req, res) => {
    try {
        const { type, file_name, file_data } = req.body || {};
        if (!type || !['logo', 'favicon'].includes(type)) {
            return res.status(400).json({ error: 'Dosya tÃƒÆ’Ã†’ÇšÂÂ¼rÃƒÆ’Ã†’ÇšÂÂ¼ geÃƒÆ’Ã†’ÇšÂÂ§ersiz.' });
        }
        const parsed = dataUrlToBuffer(file_data);
        if (!parsed) return res.status(400).json({ error: 'Dosya verisi geÃƒÆ’Ã†’ÇšÂÂ§ersiz.' });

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
        res.status(500).json({ error: 'Dosya yÃƒÆ’Ã†’ÇšÂÂ¼klenemedi.' });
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
        res.status(500).json({ error: 'Mesajlar alÃƒÆ’ââ‚¬ÂÇšÂÂ±namadÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
    }
});

router.put('/messages/:id/status', async (req, res) => {
    try {
        const { status } = req.body || {};
        await query('UPDATE contact_messages SET status = $2 WHERE id = $1', [req.params.id, status || 'read']);
        res.json({ success: true });
    } catch (err) {
        console.error('Message status update error:', err);
        res.status(500).json({ error: 'Mesaj durumu gÃƒÆ’Ã†’ÇšÂÂ¼ncellenemedi.' });
    }
});

router.put('/messages/:id/reply', async (req, res) => {
    try {
        const { reply } = req.body || {};
        if (!reply || !String(reply).trim()) {
            return res.status(400).json({ error: 'YanÃƒÆ’ââ‚¬ÂÇšÂÂ±t metni boÃƒÆ’ââ‚¬Â¦Ç¦ÂÂ¸ olamaz.' });
        }
        await query(`
            UPDATE contact_messages
            SET admin_reply = $2, status = 'replied'
            WHERE id = $1
        `, [req.params.id, String(reply).trim()]);
        res.json({ success: true });
    } catch (err) {
        console.error('Message reply error:', err);
        res.status(500).json({ error: 'Mesaj yanÃƒÆ’ââ‚¬ÂÇšÂÂ±tlanamadÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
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
        res.status(500).json({ error: 'ÃƒÆ’ââ‚¬ÂÇšÂÂ°statistikler alÃƒÆ’ââ‚¬ÂÇšÂÂ±namadÃƒÆ’ââ‚¬ÂÇšÂÂ±.' });
    }
});

router.get('/scraper/config', async (req, res) => {
    try {
        res.json({
            universities: getScraperUniversityOptions(),
            has_running_job: runningScrapeJobs.size > 0
        });
    } catch (err) {
        console.error('Scraper config error:', err);
        res.status(500).json({ error: 'Scraper ayarlari alinamadi.' });
    }
});

router.get('/scraper/summary', async (req, res) => {
    try {
        const result = await query(`
            SELECT
                COUNT(*) FILTER (WHERE source_type = 'department')::int AS tracked_departments,
                COUNT(*) FILTER (WHERE source_type = 'course')::int AS tracked_courses,
                COUNT(*) FILTER (WHERE source_type = 'exam')::int AS tracked_exams,
                COUNT(*) FILTER (WHERE last_status = 'success')::int AS successful_sources,
                COUNT(*) FILTER (WHERE last_status = 'error')::int AS failed_sources,
                MAX(last_scraped_at) AS last_scraped_at
            FROM scraper_sources
        `);
        res.json(result.rows[0] || {});
    } catch (err) {
        console.error('Scraper summary error:', err);
        res.status(500).json({ error: 'Scraper ozeti alinamadi.' });
    }
});

router.get('/scraper/logs', async (req, res) => {
    try {
        await reconcileOrphanScrapeLogs();
        await query(`
            UPDATE scraper_logs
            SET status = 'error',
                error_message = COALESCE(error_message, 'Islem yarida kaldi (sunucu yeniden baslatilmis olabilir).')
            WHERE status = 'running'
              AND created_at < NOW() - INTERVAL '30 minutes'
        `);

        const logs = await query(`
            SELECT
                sl.id,
                sl.status,
                sl.duration_seconds,
                sl.questions_added,
                sl.error_message,
                sl.created_at,
                sl.log_data->>'university_key' AS university_key,
                sl.log_data->>'stage' AS stage,
                sl.log_data->>'current_department' AS current_department,
                sl.log_data->>'current_course' AS current_course,
                sl.log_data->>'last_completed_course' AS last_completed_course,
                sl.log_data->>'last_message' AS last_message,
                COALESCE((sl.log_data->>'departments_total')::int, 0) AS departments_total,
                COALESCE((sl.log_data->>'departments_done')::int, 0) AS departments_done,
                COALESCE((sl.log_data->>'courses_total')::int, 0) AS courses_total,
                COALESCE((sl.log_data->>'courses_done')::int, 0) AS courses_done,
                COALESCE((sl.log_data->>'questions_saved')::int, 0) AS questions_saved,
                COALESCE((sl.log_data->>'questions_updated')::int, 0) AS questions_updated,
                COALESCE((sl.log_data->>'errors_count')::int, 0) AS errors_count,
                COALESCE((sl.log_data->>'skipped_departments')::int, 0) AS skipped_departments,
                COALESCE((sl.log_data->>'skipped_courses')::int, 0) AS skipped_courses,
                COALESCE((sl.log_data->>'skipped_exams')::int, 0) AS skipped_exams,
                COALESCE((sl.log_data->>'last_course_questions')::int, 0) AS last_course_questions,
                COALESCE((sl.log_data->>'force_full')::boolean, false) AS force_full
            FROM scraper_logs sl
            ORDER BY sl.created_at DESC
            LIMIT 100
        `);

        const rows = logs.rows.map((row) => {
            const jobKey = normalizeScrapeJobKey(row.university_key);
            const active = row.status === 'running' && runningScrapeJobs.has(jobKey);
            return {
                ...row,
                active,
                can_stop: active,
                mode: row.force_full ? 'full' : 'incremental'
            };
        });
        res.json(rows);
    } catch (err) {
        console.error('Scraper logs error:', err);
        res.status(500).json({ error: 'Scraper loglari alinamadi.' });
    }
});

router.get('/scraper/jobs', async (req, res) => {
    try {
        await reconcileOrphanScrapeLogs();
        const logs = await query(`
            SELECT
                sl.id,
                sl.status,
                sl.duration_seconds,
                sl.questions_added,
                sl.error_message,
                sl.created_at,
                sl.log_data->>'university_key' AS university_key,
                sl.log_data->>'stage' AS stage,
                sl.log_data->>'current_department' AS current_department,
                sl.log_data->>'current_course' AS current_course,
                sl.log_data->>'last_completed_course' AS last_completed_course,
                sl.log_data->>'last_message' AS last_message,
                COALESCE((sl.log_data->>'questions_saved')::int, 0) AS questions_saved,
                COALESCE((sl.log_data->>'questions_updated')::int, 0) AS questions_updated,
                COALESCE((sl.log_data->>'skipped_departments')::int, 0) AS skipped_departments,
                COALESCE((sl.log_data->>'skipped_courses')::int, 0) AS skipped_courses,
                COALESCE((sl.log_data->>'skipped_exams')::int, 0) AS skipped_exams,
                COALESCE((sl.log_data->>'force_full')::boolean, false) AS force_full
            FROM scraper_logs sl
            ORDER BY sl.created_at DESC
            LIMIT 100
        `);
        res.json(logs.rows.map((row) => ({ ...row, mode: row.force_full ? 'full' : 'incremental' })));
    } catch (err) {
        console.error('Scraper jobs error:', err);
        res.status(500).json({ error: 'Scraper isleri alinamadi.' });
    }
});

router.post('/scraper/start', async (req, res) => {
    try {
        await reconcileOrphanScrapeLogs();

        if (runningScrapeJobs.size > 0) {
            return res.status(409).json({ error: 'Su anda baska bir veri cekme islemi calisiyor.' });
        }

        const jobKey = normalizeScrapeJobKey(req.body?.university_key || 'ALL');
        const forceFull = req.body?.force_full === true;
        const logId = await createScraperLog(jobKey, forceFull);
        const child = spawn(process.execPath, [SCRAPER_SCRIPT_PATH], {
            cwd: path.join(__dirname, '..', '..'),
            env: {
                ...process.env,
                SCRAPER_PROGRESS: '1',
                SCRAPER_FORCE_FULL: forceFull ? '1' : '0',
                SCRAPER_UNIVERSITY: jobKey === 'ALL' ? '' : jobKey
            },
            stdio: ['ignore', 'pipe', 'pipe']
        });

        const job = {
            child,
            logId,
            forceFull,
            stopRequested: false,
            lastProgress: null,
            lastMessage: null,
            lastError: null,
            summary: null
        };

        runningScrapeJobs.set(jobKey, job);
        attachScraperProcessHandlers(jobKey, job);

        await mergeScraperLogData(logId, {
            university_key: jobKey,
            force_full: forceFull,
            stage: 'running',
            active: true
        });

        res.json({ success: true, log_id: logId, university_key: jobKey, mode: forceFull ? 'full' : 'incremental' });
    } catch (err) {
        console.error('Start scraper error:', err);
        res.status(500).json({ error: 'Veri cekme baslatilamadi.' });
    }
});

router.post('/scraper/stop', async (req, res) => {
    try {
        const jobKey = normalizeScrapeJobKey(req.body?.university_key || 'ALL');
        const job = runningScrapeJobs.get(jobKey);

        if (!job?.child) {
            return res.status(404).json({ error: 'Durdurulacak aktif is bulunamadi.' });
        }

        job.stopRequested = true;
        await mergeScraperLogData(job.logId, {
            university_key: jobKey,
            stop_requested: true,
            stage: 'stopping',
            active: true
        });

        try {
            job.child.kill('SIGTERM');
        } catch (_) {
            try {
                job.child.kill();
            } catch (__ignored) {
            }
        }

        res.json({ success: true, message: 'Stop sinyali gonderildi.' });
    } catch (err) {
        console.error('Stop scraper error:', err);
        res.status(500).json({ error: 'Veri cekme durdurulamadi.' });
    }
});

router.post('/scraper/logs/clear', async (req, res) => {
    try {
        await query('DELETE FROM scraper_logs WHERE status != $1', ['running']);
        res.json({ success: true, message: 'Gecmis scraper kayitlari temizlendi.' });
    } catch (err) {
        console.error('Clear scraper logs error:', err);
        res.status(500).json({ error: 'Islemler temizlenemedi.' });
    }
});

router.post('/scraper/clear', async (req, res) => {
    try {
        await query('DELETE FROM scraper_logs WHERE status != $1', ['running']);
        res.json({ success: true, message: 'Gecmis scraper kayitlari temizlendi.' });
    } catch (err) {
        console.error('Clear scraper logs alias error:', err);
        res.status(500).json({ error: 'Islemler temizlenemedi.' });
    }
});
module.exports = router;





