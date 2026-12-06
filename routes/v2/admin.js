const { accessEnd, gracePeriod } = require('../../services/premium-access');
﻿const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const router = express.Router();
const { config } = require('../../config');
const { authMiddleware, adminMiddleware } = require('../../middleware/v2/auth');
const { query, pool } = require('../../db-v2');
const { cancelMembership, settle } = require('./payment');
const iyzico = require('../../services/iyzico');
const { hasMailConfig, sendPasswordResetEmail } = require('../../services/email');
const { UNIVERSITY_SEED_CONFIG } = require('../../scraper/constants');
const { taskCounts } = require('../../scraper/queue-store');
const {buildQualityReport}=require('../../scraper/quality-report');
let qualityCache=null,qualityCacheAt=0,qualityPromise=null;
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
const {
    createOtpauthUrl,
    randomBase32Secret,
    verifyTotpToken,
    writeAdminAuditLog
} = require('../../services/admin-security');

const { normalizeStoredQuestion } = require('../../services/question-presentation');

const STALE_SCRAPER_RUN_MESSAGE = 'Scraper runtime oturumu bulunamadi; kosu stale olarak kapatildi.';

function generateTemporaryPassword(length = 10) {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    const bytes = crypto.randomBytes(length);
    let output = '';
    for (let i = 0; i < length; i += 1) {
        output += alphabet[bytes[i] % alphabet.length];
    }
    return output;
}

async function attachAdminMessageReplies(messages = []) {
    const messageIds = [...new Set(messages.map((item) => item.id).filter(Boolean))];
    if (!messageIds.length) return messages;

    const repliesResult = await query(`
        SELECT id, message_id, sender_type, sender_user_id, body, read_at, created_at
        FROM contact_message_replies
        WHERE message_id = ANY($1)
        ORDER BY created_at ASC
    `, [messageIds]).catch(() => ({ rows: [] }));

    const repliesByMessageId = new Map();
    for (const reply of repliesResult.rows) {
        const list = repliesByMessageId.get(reply.message_id) || [];
        list.push(reply);
        repliesByMessageId.set(reply.message_id, list);
    }

    return messages.map((message) => ({
        ...message,
        replies: repliesByMessageId.get(message.id) || []
    }));
}

router.use(authMiddleware, adminMiddleware);

router.use((req, res, next) => {
    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
    if (!isMutation) return next();

    res.on('finish', () => {
        writeAdminAuditLog({
            req,
            adminUserId: req.user?.id || req.user?.userId || null,
            action: `admin_${req.method.toLowerCase()}_${req.path.replace(/[/:]+/g, '_').replace(/^_+|_+$/g, '') || 'root'}`,
            targetType: 'admin_route',
            targetId: req.params?.id || null,
            statusCode: res.statusCode
        });
    });

    return next();
});

function parsePage(v, fallback) {
    const n = parseInt(v, 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

function getRuntimeScraperJob() {
    const job = getJobState();
    return job && isProcessRunning(job.pid) ? job : null;
}

async function getLatestRunningScrapeRun() {
    const result = await query(`
        SELECT id, source_name, mode, status, started_at, finished_at, summary, error_message
        FROM scrape_runs
        WHERE status = 'running'
        ORDER BY started_at DESC
        LIMIT 1
    `).catch(() => ({ rows: [] }));
    return result.rows[0] || null;
}

async function cancelStaleScrapeRun(runId, message) {
    if (!runId) return;
    await query(`
        UPDATE scrape_runs
        SET status = 'cancelled',
            finished_at = NOW()
        WHERE id = $1
          AND status = 'running'
    `, [runId]).catch(() => { });
}

function sanitizeScrapeRun(row) {
    if (!row) return null;
    if (row.error_message === STALE_SCRAPER_RUN_MESSAGE) {
        return { ...row, error_message: null };
    }
    return row;
}

async function reconcileScraperState() {
    const activeJob = getRuntimeScraperJob();
    if (activeJob) {
        return {
            active_job: activeJob,
            active_run: await getLatestRunningScrapeRun()
        };
    }

    clearJobState();
    const runningRun = await getLatestRunningScrapeRun();
    if (!runningRun) {
        return { active_job: null, active_run: null };
    }
    await cancelStaleScrapeRun(runningRun.id, STALE_SCRAPER_RUN_MESSAGE);
    return { active_job: null, active_run: null };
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

function normalizeRole(value) {
    return String(value || 'user').trim().toLowerCase() === 'admin' ? 'admin' : 'user';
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
        SET status = CASE WHEN $2 = 'free' THEN 'cancelled' ELSE 'expired' END,
            auto_renew = false, cancelled_at = COALESCE(cancelled_at, NOW()),
            end_date = CASE WHEN $2 = 'free' THEN LEAST(end_date, NOW()) ELSE end_date END
        WHERE user_id = $1 AND status = 'active'
    `, [userId, plan]);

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
            INSERT INTO subscriptions (user_id, plan, status, start_date, end_date, provider, auto_renew)
            VALUES ($1, 'premium', 'active', NOW(), NOW() + INTERVAL '1 month', 'admin', false)
        `, [userId]);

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
            ) AS has_v2,
            EXISTS(
                SELECT 1 FROM iyzico_memberships m JOIN users u ON u.id = m.user_id
                WHERE m.user_id = $1 AND m.reference_code IS NOT NULL AND m.access_revoked_at IS NULL AND m.paid_until > NOW()
                  AND (m.mode = 'live' OR ($2 AND u.role = 'admin' AND u.is_active))
            ) AS has_iyzico
    `, [userId, process.env.IYZICO_MODE === 'sandbox']);

    const row = result.rows[0] || {};
    return (row.has_legacy || row.has_v2 || row.has_iyzico) ? 'premium' : 'free';
}

// DASHBOARD
const reportPattern = '^\\[question\\] Hatali soru #([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$';
const reportJoin = `FROM contact_messages m
    LEFT JOIN questions q ON q.id = substring(m.subject from $1)::uuid
    LEFT JOIN exams e ON e.id=q.exam_id
    LEFT JOIN courses c ON c.id=e.course_id
    LEFT JOIN departments d ON d.id=c.department_id
    LEFT JOIN universities u ON u.id=d.university_id`;

router.get('/question-reports', async (req, res) => {
    try {
        const page = Math.min(10000, parsePage(req.query.page, 1));
        const { rows } = await query(`
            SELECT m.id, m.message, m.sender_name, m.created_at, m.question_reviewed_at,
                   q.id AS question_id, q.question_no, q.question_text, q.correct_option, q.updated_at::text AS version,
                   q.option_a,q.option_b,q.option_c,q.option_d,q.option_e,q.source_content,
                   e.title AS exam,c.name AS course,d.name AS department,u.name AS university
            ${reportJoin} WHERE m.subject ~ $1
            ORDER BY m.question_reviewed_at IS NOT NULL,m.created_at DESC,m.id LIMIT 21 OFFSET $2
        `, [reportPattern,(page-1)*20]);
        const reports = rows.slice(0,20).map(row => {
            const { source_content, option_a, option_b, option_c, option_d, option_e, ...report } = row;
            const { options, labels, media } = normalizeStoredQuestion(row);
            return { ...report, options: options.map((text,index) => ({
                text, label: labels[index],
                selectable: /^[A-Z]$/.test(labels[index]) &&
                    normalizeStoredQuestion({ ...row, admin_answer_corrected_at: true, correct_option: labels[index] }).answerKnown
            })), media };
        });
        res.set('Cache-Control','no-store').json({ reports, has_more: rows.length > 20 });
    } catch (err) {
        console.error('Question reports list:',err);
        res.status(500).json({ error: 'Bildirimler yüklenemedi.' });
    }
});

router.put('/question-reports/:id', async (req, res) => {
    const { answer, version } = req.body || {};
    if (answer !== undefined && (typeof answer !== 'string' || !/^[A-Z]$/.test(answer) || typeof version !== 'string')) {
        return res.status(400).json({ error: 'Geçerli bir cevap seçin.' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows: [report] } = await client.query(`
            SELECT q.*, q.id AS question_id ${reportJoin} WHERE m.subject ~ $1 AND m.id=$2 FOR UPDATE OF m
        `, [reportPattern,req.params.id]);
        if (!report) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Bildirim bulunamadı.' });
        }
        if (answer !== undefined) {
            const candidate = normalizeStoredQuestion({ ...report, admin_answer_corrected_at: true, correct_option: answer });
            if (!report.question_id || !candidate.answerKnown) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Bu seçenek cevap olarak kullanılamıyor.' });
            }
            const update = await client.query(`
                UPDATE questions SET correct_option=$2,admin_answer_corrected_at=NOW(),updated_at=NOW()
                WHERE id=$1 AND updated_at::text=$3
            `, [report.question_id,answer,version]);
            if (!update.rowCount) {
                await client.query('ROLLBACK');
                return res.status(409).json({ error: 'Soru değişti. Listeyi yenileyip tekrar inceleyin.' });
            }
        }
        await client.query("UPDATE contact_messages SET question_reviewed_at=NOW(),status='read' WHERE id=$1",[req.params.id]);
        await client.query('COMMIT');
        res.json({ success: true });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Question report review:',err);
        res.status(500).json({ error: 'İnceleme kaydedilemedi.' });
    } finally {
        client.release();
    }
});

router.get('/dashboard/metrics', async (req, res) => {
    try {
        const [totalUsers, activePremium, todayRegs, totalQuestions, totalExams, unreadMessages] = await Promise.all([
            query('SELECT COUNT(*)::int AS count FROM users'),
            query(`
                SELECT COUNT(*)::int AS count
                FROM users u
                JOIN (
                    SELECT s.user_id FROM subscriptions s
                    WHERE (${accessEnd}) > NOW()
                      AND COALESCE(LOWER(status), 'active') = 'active'

                    UNION

                    SELECT user_id FROM user_subscriptions
                    WHERE expires_at > NOW() AND status = 'active'

                    UNION

                    SELECT user_id FROM iyzico_memberships
                    WHERE mode = 'live' AND reference_code IS NOT NULL
                      AND paid_until + ${gracePeriod} > NOW() AND access_revoked_at IS NULL
                ) premium_users ON premium_users.user_id = u.id
                WHERE u.is_active
            `),
            query(`
                SELECT COUNT(*)::int AS count
                FROM users
                WHERE (created_at AT TIME ZONE 'Europe/Istanbul')
                    >= date_trunc('day', NOW() AT TIME ZONE 'Europe/Istanbul')
                  AND (created_at AT TIME ZONE 'Europe/Istanbul')
                    < date_trunc('day', NOW() AT TIME ZONE 'Europe/Istanbul') + INTERVAL '1 day'
            `),
            query('SELECT COUNT(*)::int AS count FROM questions'),
            query('SELECT COUNT(*)::int AS count FROM exams'),
            query("SELECT COUNT(*)::int AS count FROM contact_messages WHERE status = 'unread'")
        ]);

        res.set('Cache-Control', 'no-store').json({
            totalUsers: totalUsers.rows[0].count,
            activePremium: activePremium.rows[0].count,
            todayRegistrations: todayRegs.rows[0].count,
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
const managedIyzicoMembership = `m.reference_code IS NOT NULL
    AND (m.closed_at IS NULL OR m.paid_until > NOW())`;

router.get('/users', async (req, res) => {
    try {
        const page = parsePage(req.query.page, 1);
        const limit = Math.min(100, parsePage(req.query.limit, 20));
        const offset = (page - 1) * limit;
        const search = String(req.query.search || '').trim();

        const filters = [];
        const params = [process.env.IYZICO_MODE === 'sandbox'];
        if (search) {
            params.push(`%${search}%`);
            filters.push(`(u.email ILIKE $${params.length} OR concat_ws(' ', u.first_name, u.last_name) ILIKE $${params.length})`);
        }
        const premium = "(s_legacy.id IS NOT NULL OR s_v2.id IS NOT NULL OR s_iyzico.premium)";
        if (req.query.filter === 'premium') filters.push(premium);
        if (req.query.filter === 'user') filters.push(`NOT ${premium}`);
        if (req.query.filter === 'admin') filters.push("u.role = 'admin'");
        const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';

        const usersFrom = `
            FROM users u
            LEFT JOIN universities uni ON uni.id = u.university_id
            LEFT JOIN departments dep ON dep.id = u.department_id
            LEFT JOIN LATERAL (
                SELECT id
                FROM subscriptions s
                WHERE s.user_id = u.id
                  AND (${accessEnd}) > NOW()
                  AND COALESCE(LOWER(status), 'active') NOT IN ('expired', 'cancelled')
                ORDER BY end_date DESC
                LIMIT 1
            ) s_legacy ON true
            LEFT JOIN LATERAL (
                SELECT id FROM user_subscriptions
                WHERE user_id = u.id AND status = 'active' AND expires_at > NOW()
                ORDER BY expires_at DESC
                LIMIT 1
            ) s_v2 ON true
            CROSS JOIN LATERAL (
                SELECT COALESCE(bool_or(m.access_revoked_at IS NULL AND m.paid_until + CASE WHEN m.mode = 'live' THEN ${gracePeriod} ELSE INTERVAL '0 hours' END > NOW()), false) AS premium,
                       COUNT(*) > 0 AS managed
                FROM iyzico_memberships m
                WHERE m.user_id = u.id AND ${managedIyzicoMembership}
                  AND (m.mode = 'live' OR ($1 AND u.role = 'admin' AND u.is_active))
            ) s_iyzico
            ${where}
        `;
        const usersSql = `
            SELECT u.id, u.email, u.first_name, u.last_name, u.role, u.is_active, u.created_at, u.last_login,
                   uni.name AS university_name, dep.name AS department_name,
                   CASE WHEN ${premium} THEN 'premium' ELSE 'free' END AS plan,
                   s_iyzico.managed AS payment_managed, u.university_id, u.department_id
            ${usersFrom}
            ORDER BY u.created_at DESC, u.id DESC
            LIMIT $${params.length + 1} OFFSET $${params.length + 2}
        `;

        const [usersResult, countResult] = await Promise.all([
            query(usersSql, [...params, limit, offset]),
            query(`SELECT COUNT(*)::int AS count ${usersFrom}`, params)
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
            email, password, first_name, last_name, role = 'user', plan = 'free',
            university_id = null, department_id = null
        } = req.body || {};
        const normalizedPassword = String(password || '').trim();

        if (!email || !normalizedPassword || !first_name || !last_name) {
            return res.status(400).json({ error: 'E-posta, \u015fifre, ad ve soyad zorunludur.' });
        }
        if (normalizedPassword.length < 6) {
            return res.status(400).json({ error: '\u015eifre en az 6 karakter olmal\u0131d\u0131r.' });
        }

        await client.query('BEGIN');

        const exists = await client.query('SELECT id FROM users WHERE email = $1', [email]);
        if (exists.rows.length > 0) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'Bu e-posta zaten kay\u0131tl\u0131.' });
        }

        const hash = await bcrypt.hash(normalizedPassword, 10);
        const normalizedRole = normalizeRole(role);
        const inserted = await client.query(`
            INSERT INTO users (email, password_hash, first_name, last_name, role, university_id, department_id, is_active)
            VALUES ($1, $2, $3, $4, $5, $6, $7, true)
            RETURNING id
        `, [email, hash, first_name, last_name, normalizedRole, university_id || null, department_id || null]);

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
            email, first_name, last_name, role, plan, university_id, department_id, is_active
        } = req.body || {};

        await client.query('BEGIN');

        const normalizedRole = role === undefined ? undefined : normalizeRole(role);
        await client.query(`
            UPDATE users
            SET email = COALESCE($2, email),
                first_name = COALESCE($3, first_name),
                last_name = COALESCE($4, last_name),
                role = COALESCE($5, role),
                university_id = $6,
                department_id = $7,
                is_active = COALESCE($8, is_active)
            WHERE id = $1
        `, [id, email || null, first_name || null, last_name || null, normalizedRole, university_id || null, department_id || null, is_active]);

        if (plan !== undefined) {
            const managed = await client.query(`
                SELECT 1 FROM iyzico_memberships m JOIN users u ON u.id = m.user_id
                WHERE m.user_id = $1 AND ${managedIyzicoMembership}
                  AND (m.mode = 'live' OR ($2 AND u.role = 'admin' AND u.is_active))
                LIMIT 1
            `, [id, process.env.IYZICO_MODE === 'sandbox']);
            if (managed.rowCount) {
                await client.query('ROLLBACK');
                return res.status(409).json({ error: 'Bu hesabın iyzico aboneliğini Abonelikler ekranından yönetin.' });
            }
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
    if (!hasMailConfig()) {
        return res.status(503).json({ error: 'E-posta gönderimi için geçerli SMTP ayarları gerekiyor. Kullanıcının şifresi değişmedi.' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await client.query(`
            SELECT id, email, first_name, last_name, role, is_active
            FROM users
            WHERE id = $1
            FOR UPDATE NOWAIT
        `, [req.params.id]);
        const user = result.rows[0];
        if (!user) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Kullanici bulunamadi.' });
        }
        if (!user.is_active) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Askidaki kullaniciya sifre e-postasi gonderilemez.' });
        }

        const temporaryPassword = generateTemporaryPassword();
        const passwordHash = await bcrypt.hash(temporaryPassword, 10);
        const loginUrl = user.role === 'admin'
            ? `${config.baseUrl || 'http://localhost:3000'}/admin`
            : `${config.baseUrl || 'http://localhost:3000'}/login.html`;
        const appName = user.role === 'admin'
            ? 'Acik ve Uzaktan Akademi Admin Paneli'
            : 'Acik ve Uzaktan Akademi';

        await client.query('UPDATE users SET password_hash = $2 WHERE id = $1', [user.id, passwordHash]);
        await sendPasswordResetEmail({
            to: user.email,
            temporaryPassword,
            appName,
            loginUrl
        });
        await client.query('COMMIT');

        res.json({ success: true, emailed: true, email: user.email });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => { });
        console.error('Reset password error:', err.code || err.name);
        if (err.code === '55P03') {
            return res.status(409).json({ error: 'Bu hesap için başka bir işlem sürüyor. Biraz sonra tekrar deneyin.' });
        }
        if (err && err.code === 'EAUTH') {
            return res.status(502).json({ error: 'SMTP giriş bilgileri reddedildi. Kullanıcının şifresi değişmedi.' });
        }
        res.status(502).json({ error: 'Yeni şifre e-postası gönderilemedi. İşlemi tekrar deneyin.' });
    } finally {
        client.release();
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
router.get('/subscriptions/statistics', async (_req, res) => {
    try {
        const { getSubscriptionStatistics } = require('../../services/subscription-statistics');
        res.set('Cache-Control', 'no-store').json(await getSubscriptionStatistics());
    } catch (error) {
        console.error('Subscription statistics failed:', error.code || error.name);
        res.status(503).json({ error: 'Abonelik istatistikleri şu anda alınamıyor.' });
    }
});

router.get('/subscriptions/statistics/payments', async (req, res) => {
    try {
        const { getPaymentLedger } = require('../../services/subscription-statistics');
        const rows = await getPaymentLedger(String(req.query.month || ''));
        res.set('Cache-Control', 'no-store').json({ data: rows });
    } catch (error) {
        console.error('Payment ledger failed:', error.code || error.name);
        res.status(error.status || 503).json({ error: error.status === 400 ? error.message : 'Tahsilat kayıtları alınamadı.' });
    }
});

router.get('/subscriptions', async (req, res) => {
    try {
        const page = parsePage(req.query.page, 1);
        const limit = parsePage(req.query.limit, 50);
        const offset = (page - 1) * limit;

        const search = String(req.query.search || '').trim();
        const subscriptions = `
            WITH records AS (
                SELECT s.id, s.user_id, s.plan, s.status, s.start_date,
                       CASE WHEN LOWER(s.status) IN ('cancelled', 'canceled') AND s.provider IS DISTINCT FROM 'iyzico'
                            THEN LEAST(s.end_date, s.cancelled_at) ELSE s.end_date END AS end_date, s.created_at,
                       CASE WHEN s.provider='iyzico_oneoff' THEN 'oneoff' ELSE 'legacy' END AS source, NULL::text AS mode, false AS auto_renew,
                       CASE WHEN s.provider = 'admin' OR (s.provider IS NULL AND LOWER(s.plan) = 'premium'
                         AND s.provider_subscription_id IS NULL) THEN 'admin' ELSE s.provider END AS provider, (${accessEnd}) AS access_end_date
                FROM subscriptions s
                WHERE NOT EXISTS (
                    SELECT 1 FROM iyzico_memberships m WHERE m.reference_code::text = s.provider_subscription_id
                )
                UNION ALL
                SELECT s.id, s.user_id, p.name, s.status, s.starts_at, s.expires_at, s.created_at,
                       'v2', NULL, false, NULL::text, s.expires_at
                FROM user_subscriptions s JOIN subscription_plans p ON p.id = s.plan_id
                WHERE NOT EXISTS (
                    SELECT 1 FROM iyzico_memberships m WHERE m.reference_code::text = s.payment_provider_id
                ) AND NOT EXISTS (
                    SELECT 1 FROM subscriptions l WHERE l.user_id = s.user_id
                      AND (l.provider_subscription_id = s.payment_provider_id OR l.start_date = s.starts_at)
                )
                UNION ALL
                SELECT m.id, m.user_id, p.name,
                       CASE WHEN m.access_revoked_at IS NOT NULL THEN 'revoked'
                            WHEN m.mode = 'live' AND m.paid_until <= NOW() AND m.paid_until + ${gracePeriod} > NOW() THEN 'active'
                            WHEN m.paid_until <= NOW() AND LOWER(m.provider_status) IN ('active','unpaid')
                            THEN 'expired' ELSE LOWER(m.provider_status) END,
                       COALESCE(m.paid_since, mirror.start_date), LEAST(m.paid_until, m.access_revoked_at),
                       m.checkout_expires_at, 'iyzico', m.mode, m.closed_at IS NULL, 'iyzico', LEAST(m.paid_until + ${gracePeriod}, m.access_revoked_at)
                FROM iyzico_memberships m JOIN subscription_plans p ON p.id = m.plan_id
                LEFT JOIN LATERAL (
                    SELECT s.start_date FROM subscriptions s WHERE s.provider_subscription_id = m.reference_code::text
                    ORDER BY s.created_at LIMIT 1
                ) mirror ON true
                WHERE m.mode = 'live'
                  AND m.reference_code IS NOT NULL
                  AND m.paid_until IS NOT NULL
            ), ranked_admin AS (
                SELECT r.id, row_number() OVER (
                    PARTITION BY r.user_id
                    ORDER BY COALESCE(LOWER(r.status) = 'active' AND r.end_date > NOW(), false) DESC,
                             COALESCE(r.start_date, r.created_at) DESC NULLS LAST,
                             r.created_at DESC NULLS LAST, r.id
                ) AS position
                FROM records r WHERE r.provider = 'admin'
            ), current_records AS (
                SELECT r.* FROM records r
                LEFT JOIN ranked_admin a ON a.id = r.id
                WHERE a.position = 1 OR a.id IS NULL
            )
        `;
        const from = `FROM current_records r JOIN users u ON u.id = r.user_id
            WHERE u.email ILIKE $1 OR concat_ws(' ', u.first_name, u.last_name) ILIKE $1`;
        const [list, count] = await Promise.all([
            query(`${subscriptions}
                SELECT r.*, u.first_name, u.last_name, u.email,
                       r.source = 'iyzico' AND r.auto_renew AND r.mode = $4 AS can_cancel,
                       r.status = 'revoked' AND r.mode = $4 AND EXISTS (
                           SELECT 1 FROM iyzico_memberships m WHERE m.id = r.id AND m.paid_until > NOW()
                       ) OR (r.source='oneoff' AND r.status IN ('cancelled','expired') AND EXISTS (
                           SELECT 1 FROM iyzico_checkout_orders o JOIN subscriptions s ON s.provider_subscription_id=o.id::text
                           WHERE s.id=r.id AND o.mode='live' AND o.completed_at IS NOT NULL AND o.paid_until>NOW()
                       )) AS can_restore
                ${from} ORDER BY r.created_at DESC NULLS LAST, r.id LIMIT $2 OFFSET $3
            `, [`%${search}%`, limit, offset, iyzico.getConfig()?.mode || null]),
            query(`${subscriptions} SELECT COUNT(*)::int AS count ${from}`, [`%${search}%`])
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

router.post(['/subscriptions/:id/cancel-renewal', '/subscriptions/:id/cancel-access', '/subscriptions/:id/restore-access', '/subscriptions/:id/sync'], async (req, res) => {
    try {
        const oneOff = (await query("SELECT id FROM subscriptions WHERE id=$1 AND provider='iyzico_oneoff'",[req.params.id])).rows[0];
        if(oneOff) {
            const action=req.path.split('/').pop();
            if(!['cancel-access','restore-access'].includes(action))return res.status(400).json({error:'Tek seferlik üyelikte otomatik yenileme bulunmaz.'});
            const result=await require('../../services/one-time-admin').manageOneTimeAccess(oneOff.id,action);
            if(!result.rowCount)return res.status(409).json({error:'İşlem uygulanamadı veya geri açılabilecek ücretli süre kalmadı.'});
            return res.json({success:true});
        }
        const { rows: [membership] } = await query(`
            SELECT * FROM iyzico_memberships
            WHERE id = $1 AND mode = 'live' AND reference_code IS NOT NULL
        `, [req.params.id]);
        if (!membership) return res.status(404).json({ error: 'iyzico aboneliği bulunamadı.' });
        if (iyzico.getConfig()?.mode !== membership.mode) {
            return res.status(409).json({ error: 'Bu aboneliğin iyzico ortamı şu anda yapılandırılmamış.' });
        }
        if (req.path.endsWith('/sync')) {
            await settle(iyzico.getConfig(), membership);
            return res.json({ success: true });
        }
        if (req.path.endsWith('/restore-access')) {
            const restored = await query(`
                WITH restored AS (
                    UPDATE iyzico_memberships SET access_revoked_at = NULL
                    WHERE id = $1 AND access_revoked_at IS NOT NULL AND paid_until > NOW()
                    RETURNING user_id, reference_code, paid_until
                ), legacy AS (
                    UPDATE subscriptions s SET status = 'active', end_date = r.paid_until, auto_renew = false
                    FROM restored r WHERE s.user_id = r.user_id AND s.provider = 'iyzico'
                      AND s.provider_subscription_id = r.reference_code::text
                ), mirror AS (
                    UPDATE user_subscriptions s SET status = 'active', expires_at = r.paid_until
                    FROM restored r WHERE s.user_id = r.user_id AND s.payment_provider_id = r.reference_code::text
                )
                SELECT 1 FROM restored
            `, [membership.id]);
            if (!restored.rowCount) return res.status(409).json({ error: 'Geri açılabilecek ücretli erişim süresi kalmadı.' });
            return res.json({ success: true });
        }
        const cancelled = await cancelMembership(membership.user_id, membership.reference_code, membership.mode);
        if (!cancelled) return res.status(404).json({ error: 'iyzico aboneliği bulunamadı.' });
        if (req.path.endsWith('/cancel-access')) {
            await query(`WITH revoked AS (
                UPDATE iyzico_memberships SET access_revoked_at = COALESCE(access_revoked_at, NOW())
                WHERE id = $1 RETURNING user_id, reference_code, access_revoked_at
            ), legacy AS (
                UPDATE subscriptions s SET status='cancelled', auto_renew=false, end_date=LEAST(s.end_date,r.access_revoked_at)
                FROM revoked r WHERE s.user_id=r.user_id AND s.provider='iyzico' AND s.provider_subscription_id=r.reference_code::text
            )
            UPDATE user_subscriptions s SET expires_at=LEAST(s.expires_at,r.access_revoked_at)
            FROM revoked r WHERE s.user_id=r.user_id AND s.payment_provider_id=r.reference_code::text`, [membership.id]);
        }
        res.json({ success: true });
    } catch (err) {
        console.error('Admin subscription cancellation failed:', err.message);
        res.status(502).json({ error: 'Abonelik işlemi doğrulanamadı. Durumu iyzico ile eşitleyip yeniden deneyin.' });
    }
});

router.put('/subscriptions/:id', async (req, res) => {
    try {
        const { status } = req.body || {};
        if (!['active', 'cancelled'].includes(status)) {
            return res.status(400).json({ error: 'Geçersiz abonelik durumu.' });
        }
        const updated = await query(`
            WITH original AS MATERIALIZED (
                SELECT id, user_id, start_date FROM subscriptions
                WHERE id = $1 AND COALESCE(provider, '') NOT IN ('iyzico','iyzico_oneoff')
                FOR UPDATE
            ), changed AS (
                UPDATE subscriptions s
                SET status = $2::text,
                    start_date = CASE WHEN $2 = 'active' THEN NOW() ELSE s.start_date END,
                    end_date = CASE WHEN $2 = 'active' THEN NOW() + INTERVAL '1 month'
                                    ELSE LEAST(s.end_date, COALESCE(s.cancelled_at, NOW())) END,
                    auto_renew = false,
                    user_cancelled = $2 = 'cancelled',
                    cancelled_at = CASE WHEN $2 = 'cancelled' THEN COALESCE(s.cancelled_at, NOW()) END
                FROM original o WHERE s.id = o.id
                RETURNING s.user_id, s.start_date, s.end_date, o.start_date AS previous_start
            ), mirror AS (
                UPDATE user_subscriptions us
                SET status = $2::text, starts_at = c.start_date, expires_at = c.end_date
                FROM changed c
                WHERE us.user_id = c.user_id AND us.starts_at = c.previous_start
                  AND us.payment_provider_id IS NULL
            )
            SELECT 1 FROM changed
        `, [req.params.id, status]);
        if (!updated.rowCount) return res.status(404).json({ error: 'Düzenlenebilir abonelik bulunamadı.' });
        res.json({ success: true });
    } catch (err) {
        console.error('Update subscription error:', err);
        res.status(500).json({ error: 'Abonelik güncellenemedi.' });
    }
});

router.delete('/subscriptions/:id', async (req, res) => {
    try {
        const id = req.params.id;
        const existing = await query(`
            SELECT id, user_id, status, start_date, end_date
            FROM subscriptions
            WHERE id = $1 AND COALESCE(provider, '') <> 'iyzico'
            LIMIT 1
        `, [id]);

        const subscription = existing.rows[0];
        if (!subscription) {
            return res.status(404).json({ error: 'Abonelik bulunamadi.' });
        }

        const isExpired = subscription.status === 'expired'
            || (subscription.end_date && new Date(subscription.end_date).getTime() <= Date.now());

        if (!isExpired) {
            return res.status(400).json({ error: 'Yalnizca suresi dolmus abonelikler silinebilir.' });
        }

        await query('DELETE FROM subscriptions WHERE id = $1', [id]);
        await query(`
            DELETE FROM user_subscriptions
            WHERE user_id = $1
              AND starts_at = $2
              AND payment_provider_id IS NULL
              AND status = 'expired'
              AND expires_at <= NOW()
        `, [subscription.user_id, subscription.start_date]).catch(() => { });

        res.json({ success: true });
    } catch (err) {
        console.error('Delete subscription error:', err);
        res.status(500).json({ error: 'Abonelik silinemedi.' });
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
        const result = await query(`
            SELECT id, email, first_name, last_name, role, admin_two_factor_enabled, admin_two_factor_confirmed_at
            FROM users
            WHERE id = $1
        `, [adminId]);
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

router.get('/security', async (req, res) => {
    try {
        const adminId = req.user.id || req.user.userId;
        const [profileResult, auditCountResult] = await Promise.all([
            query(`
                SELECT admin_two_factor_enabled, admin_two_factor_confirmed_at
                FROM users
                WHERE id = $1
                LIMIT 1
            `, [adminId]),
            query('SELECT COUNT(*)::int AS count FROM admin_audit_logs')
        ]);
        const profile = profileResult.rows[0] || {};
        res.json({
            two_factor_enabled: Boolean(profile.admin_two_factor_enabled),
            two_factor_confirmed_at: profile.admin_two_factor_confirmed_at || null,
            allowlist_enabled: config.adminIpAllowlist.length > 0,
            allowlist_entries: config.adminIpAllowlist,
            audit_log_count: auditCountResult.rows[0]?.count || 0
        });
    } catch (err) {
        console.error('Security state error:', err);
        res.status(500).json({ error: 'Guvenlik durumu alinamadi.' });
    }
});

router.post('/security/2fa/setup', async (req, res) => {
    try {
        const adminId = req.user.id || req.user.userId;
        const result = await query(`
            SELECT id, email, admin_two_factor_secret, admin_two_factor_enabled
            FROM users
            WHERE id = $1 AND role = 'admin'
            LIMIT 1
        `, [adminId]);
        const admin = result.rows[0];
        if (!admin) return res.status(404).json({ error: 'Admin bulunamadi.' });

        const secret = admin.admin_two_factor_secret || randomBase32Secret();
        if (!admin.admin_two_factor_secret || admin.admin_two_factor_enabled) {
            await query(`
                UPDATE users
                SET admin_two_factor_secret = $2,
                    admin_two_factor_enabled = false,
                    admin_two_factor_confirmed_at = NULL
                WHERE id = $1
            `, [adminId, secret]);
        }

        const issuer = 'Acik ve Uzaktan Akademi Admin';
        res.json({
            secret,
            manual_entry_key: secret,
            otpauth_url: createOtpauthUrl({ issuer, accountName: admin.email, secret }),
            issuer,
            account_name: admin.email
        });
    } catch (err) {
        console.error('2FA setup error:', err);
        res.status(500).json({ error: '2FA kurulumu baslatilamadi.' });
    }
});

router.post('/security/2fa/enable', async (req, res) => {
    try {
        const adminId = req.user.id || req.user.userId;
        const { password, otp } = req.body || {};
        const result = await query(`
            SELECT id, email, password_hash, admin_two_factor_secret
            FROM users
            WHERE id = $1 AND role = 'admin'
            LIMIT 1
        `, [adminId]);
        const admin = result.rows[0];
        if (!admin) return res.status(404).json({ error: 'Admin bulunamadi.' });
        if (!password || !otp) return res.status(400).json({ error: 'Sifre ve 2FA kodu zorunludur.' });

        const passwordOk = await bcrypt.compare(String(password), admin.password_hash || '');
        if (!passwordOk) return res.status(403).json({ error: 'Sifre dogrulanamadi.' });
        if (!admin.admin_two_factor_secret) return res.status(400).json({ error: 'Once 2FA kurulumunu baslatin.' });
        if (!verifyTotpToken(admin.admin_two_factor_secret, otp)) {
            return res.status(400).json({ error: '2FA kodu gecersiz.' });
        }

        await query(`
            UPDATE users
            SET admin_two_factor_enabled = true,
                admin_two_factor_confirmed_at = NOW()
            WHERE id = $1
        `, [adminId]);

        await writeAdminAuditLog({
            req,
            adminUserId: adminId,
            action: 'admin_2fa_enabled',
            targetType: 'security',
            targetId: adminId,
            statusCode: 200
        });

        res.json({ success: true });
    } catch (err) {
        console.error('2FA enable error:', err);
        res.status(500).json({ error: '2FA etkinlestirilemedi.' });
    }
});

router.post('/security/2fa/disable', async (req, res) => {
    try {
        const adminId = req.user.id || req.user.userId;
        const { password, otp } = req.body || {};
        const result = await query(`
            SELECT id, password_hash, admin_two_factor_secret
            FROM users
            WHERE id = $1 AND role = 'admin'
            LIMIT 1
        `, [adminId]);
        const admin = result.rows[0];
        if (!admin) return res.status(404).json({ error: 'Admin bulunamadi.' });
        if (!password || !otp) return res.status(400).json({ error: 'Sifre ve 2FA kodu zorunludur.' });

        const passwordOk = await bcrypt.compare(String(password), admin.password_hash || '');
        if (!passwordOk) return res.status(403).json({ error: 'Sifre dogrulanamadi.' });
        if (!verifyTotpToken(admin.admin_two_factor_secret, otp)) {
            return res.status(400).json({ error: '2FA kodu gecersiz.' });
        }

        await query(`
            UPDATE users
            SET admin_two_factor_enabled = false,
                admin_two_factor_secret = NULL,
                admin_two_factor_confirmed_at = NULL
            WHERE id = $1
        `, [adminId]);

        await writeAdminAuditLog({
            req,
            adminUserId: adminId,
            action: 'admin_2fa_disabled',
            targetType: 'security',
            targetId: adminId,
            statusCode: 200
        });

        res.json({ success: true });
    } catch (err) {
        console.error('2FA disable error:', err);
        res.status(500).json({ error: '2FA kapatilamadi.' });
    }
});

router.get('/security/audit-logs', async (req, res) => {
    try {
        const page = parsePage(req.query.page, 1);
        const limit = Math.min(parsePage(req.query.limit, 50), 100);
        const offset = (page - 1) * limit;
        const [logsResult, totalResult] = await Promise.all([
            query(`
                SELECT
                    l.id,
                    l.action,
                    l.target_type,
                    l.target_id,
                    l.ip_address,
                    l.user_agent,
                    l.request_method,
                    l.request_path,
                    l.metadata,
                    l.created_at,
                    u.email AS admin_email,
                    u.first_name,
                    u.last_name
                FROM admin_audit_logs l
                LEFT JOIN users u ON u.id = l.admin_user_id
                ORDER BY l.created_at DESC
                LIMIT $1 OFFSET $2
            `, [limit, offset]),
            query('SELECT COUNT(*)::int AS count FROM admin_audit_logs')
        ]);

        res.json({
            logs: logsResult.rows,
            total: totalResult.rows[0]?.count || 0,
            page,
            totalPages: Math.max(1, Math.ceil((totalResult.rows[0]?.count || 0) / limit))
        });
    } catch (err) {
        console.error('Audit logs error:', err);
        res.status(500).json({ error: 'Audit loglari alinamadi.' });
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
        const { type, file_data } = req.body || {};
        if (!type || !['logo', 'favicon'].includes(type)) {
            return res.status(400).json({ error: 'Dosya turu gecersiz.' });
        }
        const parsed = dataUrlToBuffer(file_data);
        if (!parsed) return res.status(400).json({ error: 'Dosya verisi gecersiz.' });

        const uploadsDir = ensureUploadsDir();
        const { mime, buffer } = parsed;
        const ext = mime === 'image/png' && buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? '.png'
            : mime === 'image/jpeg' && buffer.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ? '.jpg'
            : mime === 'image/webp' && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP' ? '.webp'
            : mime === 'image/x-icon' && buffer.subarray(0, 4).equals(Buffer.from('00000100', 'hex')) ? '.ico' : null;
        if (!ext || buffer.length > 2 * 1024 * 1024) return res.status(400).json({ error: 'En fazla 2 MB PNG, JPEG, WebP veya ICO yükleyin.' });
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
        const source = String(req.query.source || '').trim().toLowerCase();
        const allowedSources = new Set(['login', 'register', 'feedback', 'question']);
        const filters = [];
        const params = [];

        if (allowedSources.has(source)) {
            if (source === 'feedback') {
                filters.push(`(
                    subject IS NULL
                    OR (
                        LOWER(subject) NOT LIKE '[login] %'
                        AND LOWER(subject) NOT LIKE '[register] %'
                        AND LOWER(subject) NOT LIKE '[question] %'
                    )
                )`);
            } else {
                params.push(`[${source}] %`);
                filters.push(`LOWER(subject) LIKE LOWER($${params.length})`);
            }
        }

        const whereClause = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
        params.push(limit, offset);

        const msgs = await query(
            `
                SELECT
                    m.*,
                    COALESCE(latest_reply.created_at, m.created_at) AS last_activity_at,
                    COALESCE(unread_user_reply.count, 0) AS unread_user_reply_count
                FROM contact_messages m
                LEFT JOIN LATERAL (
                    SELECT created_at
                    FROM contact_message_replies
                    WHERE message_id = m.id
                    ORDER BY created_at DESC
                    LIMIT 1
                ) latest_reply ON true
                LEFT JOIN LATERAL (
                    SELECT COUNT(*)::int AS count
                    FROM contact_message_replies
                    WHERE message_id = m.id
                      AND sender_type = 'user'
                      AND read_at IS NULL
                ) unread_user_reply ON true
                ${whereClause.replace(/\bu\./g, 'm.')}
                ORDER BY COALESCE(latest_reply.created_at, m.created_at) DESC
                LIMIT $${params.length - 1} OFFSET $${params.length}
            `,
            params
        );
        const totalRes = await query(
            `SELECT COUNT(*)::int AS count FROM contact_messages m ${whereClause.replace(/\bu\./g, 'm.')}`,
            params.slice(0, params.length - 2)
        );

        const messages = await attachAdminMessageReplies(msgs.rows);

        res.json({
            messages,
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
        await query(`
            UPDATE contact_message_replies
            SET read_at = NOW()
            WHERE message_id = $1
              AND sender_type = 'user'
              AND read_at IS NULL
        `, [req.params.id]).catch(() => { });
        res.json({ success: true });
    } catch (err) {
        console.error('Message status update error:', err);
        res.status(500).json({ error: 'Mesaj durumu guncellenemedi.' });
    }
});

router.get('/messages/:id/thread', async (req, res) => {
    try {
        const result = await query(`
            SELECT *
            FROM contact_messages
            WHERE id = $1
            LIMIT 1
        `, [req.params.id]);

        if (!result.rows.length) {
            return res.status(404).json({ error: 'Mesaj bulunamadi.' });
        }

        const [thread] = await attachAdminMessageReplies(result.rows);
        res.json({ message: thread });
    } catch (err) {
        console.error('Message thread error:', err);
        res.status(500).json({ error: 'Mesaj konusmasi alinamadi.' });
    }
});

router.put('/messages/:id/reply', async (req, res) => {
    try {
        const { reply } = req.body || {};
        if (!reply || !String(reply).trim()) {
            return res.status(400).json({ error: 'Yanit metni bos olamaz.' });
        }
        await query(`
            INSERT INTO contact_message_replies (message_id, sender_type, sender_user_id, body)
            VALUES ($1, 'admin', $2, $3)
        `, [req.params.id, req.user.id || req.user.userId || null, String(reply).trim()]).catch(() => { });
        await query(`
            UPDATE contact_messages
            SET admin_reply = $2, status = 'replied', reply_read_at = NULL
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

router.get('/scraper/quality',async(req,res)=>{
    try{
        if (req.query.view === 'overview') return res.json(await buildQualityReport(query, { overview: true }));
        if(!qualityCache || Date.now()-qualityCacheAt>60000){
            if(!qualityPromise)qualityPromise=buildQualityReport(query).then(value=>{qualityCache=value;qualityCacheAt=Date.now();return value}).finally(()=>{qualityPromise=null});
            await qualityPromise;
        }
        res.json(qualityCache);
    }catch(error){console.error('Scraper quality report:',error.message);res.status(500).json({error:'Veri sağlığı raporu alınamadı.'});}
});

router.get('/scraper/config', async (req, res) => {
    try {
        const scraperState = await reconcileScraperState();
        const configuredUniversities = UNIVERSITY_SEED_CONFIG.map((item) => ({
            key: item.key,
            label: item.name
        }));
        res.json({
            disabled: false,
            universities: [
                { key: 'ALL', label: 'Tum Universiteler' },
                ...configuredUniversities
            ],
            safe_defaults: {
                mode: 'full',
                rebuild_seeds: false,
                force_exams: true
            },
            source_url: 'https://lolonolo.com/',
            engine: 'durable-v2',
            has_running_job: Boolean(scraperState.active_job || scraperState.active_run),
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
        const scraperState = await reconcileScraperState();
        const runs = await query(`
            SELECT id, mode, status, started_at, finished_at, summary, error_message
            FROM scrape_runs ORDER BY started_at DESC LIMIT 1
        `);
        const status = {
            has_running_job: Boolean(scraperState.active_job || scraperState.active_run),
            active_job: scraperState.active_job,
            active_run: scraperState.active_run,
            latest_run: sanitizeScrapeRun(runs.rows[0] || null)
        };
        if (req.query.view === 'status') return res.json(status);
        const [u, d, c, e, q, issues] = await Promise.all([
            query('SELECT COUNT(*)::int AS count FROM universities'),
            query('SELECT COUNT(*)::int AS count FROM departments'),
            query('SELECT COUNT(*)::int AS count FROM courses'),
            query('SELECT COUNT(*)::int AS count FROM exams'),
            query('SELECT COUNT(*)::int AS count FROM questions'),
            query('SELECT COUNT(*)::int AS count FROM scrape_issues')
        ]);
        res.json({
            ...status,
            tracked_universities: u.rows[0].count,
            tracked_departments: d.rows[0].count,
            tracked_courses: c.rows[0].count,
            tracked_exams: e.rows[0].count,
            tracked_questions: q.rows[0].count,
            total_issues: issues.rows[0].count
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
        const scraperState = await reconcileScraperState();
        const runs = await query(`
            SELECT id, source_name, mode, status, started_at, finished_at, summary, error_message
            FROM scrape_runs
            ORDER BY started_at DESC
            LIMIT 20
        `);
        res.json({
            active_job: scraperState.active_job,
            active_run: scraperState.active_run,
            jobs: runs.rows.map(sanitizeScrapeRun)
        });
    } catch (err) {
        console.error('Scraper jobs error:', err);
        res.status(500).json({ error: 'Scraper isleri alinamadi.' });
    }
});

router.post('/scraper/start', async (req, res) => {
    try {
        const { mode = 'incremental', university_key = 'ALL', rebuild_seeds = false, force_exams = true } = req.body || {};
        const normalizedMode = String(mode || 'incremental').toLowerCase() === 'full' ? 'full' : 'incremental';
        const normalizedUniversityKey = String(university_key || 'ALL').trim() || 'ALL';
        const normalizedForceExams = normalizedMode === 'full' && Boolean(force_exams);
        const scraperState = await reconcileScraperState();

        if (scraperState.active_job || scraperState.active_run) {
            return res.status(409).json({ error: 'Aktif bir scraper isi zaten calisiyor.' });
        }

        const job = startManagedScraper({
            mode: normalizedMode,
            universityKey: normalizedUniversityKey,
            rebuildSeeds: Boolean(rebuild_seeds),
            forceExams: normalizedForceExams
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
        const latestRun = await getLatestRunningScrapeRun();

        if (latestRun && !result.stopped) {
            await query(`
                UPDATE scrape_runs
                SET status = 'cancelled', finished_at = NOW(), error_message = 'Admin panelden durduruldu.'
                WHERE id = $1
            `, [latestRun.id]).catch(() => {});
        }

        res.json({
            success: true,
            message: result.stopped ? 'Scraper durdurma sinyali gonderildi.' : 'Calisan bir scraper isi bulunamadi.',
            ...result
        });
    } catch (err) {
        console.error('Scraper stop error:', err);
        res.status(500).json({ error: 'Scraper durdurulamadi.' });
    }
});

router.post('/scraper/resume', async (req, res) => {
    try {
        const state = await reconcileScraperState();
        if (state.active_job || state.active_run) return res.status(409).json({ error: 'Önce çalışan taramayı duraklatın.' });
        const runId = String(req.body?.run_id || '');
        if (!/^[0-9a-f-]{36}$/i.test(runId)) return res.status(400).json({ error: 'Geçerli tarama kimliği gerekli.' });
        const result = await query('SELECT id,mode,summary FROM scrape_runs WHERE id=$1',[runId]);
        const run = result.rows[0];
        if (!run || run.summary?.engine !== 'durable-v2') return res.status(400).json({ error: 'Bu kayıt devam ettirilemiyor; yeni tam tarama başlatın.' });
        const job = startManagedScraper({ resumeRunId: run.id, mode: run.mode, universityKey: run.summary.university_key || 'ALL' });
        res.json({ success: true, job });
    } catch (error) {
        res.status(error.code === 'SCRAPER_ALREADY_RUNNING' ? 409 : 500).json({ error: 'Tarama devam ettirilemedi.' });
    }
});

router.get('/scraper/coverage', async (req, res) => {
    try {
        let runId = String(req.query.run_id || '');
        if (!runId) runId = (await query('SELECT id FROM scrape_runs ORDER BY started_at DESC LIMIT 1')).rows[0]?.id;
        if (!runId) return res.json({ run_id: null, queue: null, tasks: [], total: 0, page: 1, source_pages: 0 });
        if (!/^[0-9a-f-]{36}$/i.test(runId)) return res.status(400).json({ error: 'Geçersiz tarama kimliği.' });
        const filter = String(req.query.status || 'problems');
        const statuses = filter === 'problems' ? ['failed','unavailable','done'] : ['pending','running','done','failed','unavailable'].includes(filter) ? [filter] : ['pending','running','done','failed','unavailable'];
        const warningFilter = filter === 'problems' ? " AND (status <> 'done' OR last_error IS NOT NULL)" : '';
        const page = Math.max(1,Math.min(Number.parseInt(req.query.page,10)||1,100000));
        const [queue, count, tasks, source] = await Promise.all([
            taskCounts(runId),
            query(`SELECT COUNT(*)::int count FROM scrape_tasks WHERE run_id=$1 AND status=ANY($2::varchar[])${warningFilter}`,[runId,statuses]),
            query(`SELECT id,kind,source_url,status,attempts,last_error,updated_at,payload->>'course_name' course_name,payload->>'department_name' department_name,payload->>'title' title
                FROM scrape_tasks WHERE run_id=$1 AND status=ANY($2::varchar[])${warningFilter} ORDER BY updated_at DESC,id DESC LIMIT 5 OFFSET $3`,[runId,statuses,(page-1)*5]),
            query('SELECT COUNT(*)::int count FROM scrape_source_index WHERE seen_run_id=$1',[runId])
        ]);
        res.json({ run_id: runId, queue, tasks: tasks.rows, total: count.rows[0].count, page, source_pages: source.rows[0].count });
    } catch (error) {
        console.error('Scraper coverage error:',error.message);
        res.status(500).json({ error: 'Tarama kapsamı alınamadı.' });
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

module.exports = router;
