const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { query } = require('../../db-v2');
const { cancelSubscription: cancelLemonSubscription, createCheckout, verifyWebhookSignature } = require('../../services/lemon-squeezy');
const { config } = require('../../config');

const JWT_SECRET = config.jwtSecret;
const OPTION_KEYS = ['A', 'B', 'C', 'D', 'E'];

function buildSchoolKey(value = '') {
    return String(value || 'school').toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}

async function resolveRegistrationTargets(schoolKey, departmentIdx) {
    if (!schoolKey) return { universityId: null, departmentId: null };

    const universities = await query(`
        SELECT id, name, slug
        FROM universities
        WHERE is_active = true
        ORDER BY name
    `);

    const university = universities.rows.find((row) => buildSchoolKey(row.slug || row.name) === schoolKey);
    if (!university) return { universityId: null, departmentId: null };

    const departments = await query(`
        SELECT id, name
        FROM departments
        WHERE university_id = $1
        ORDER BY name
    `, [university.id]);

    const parsedIdx = Number.parseInt(departmentIdx, 10);
    const department = Number.isInteger(parsedIdx) && parsedIdx >= 0 ? departments.rows[parsedIdx] : null;

    return {
        universityId: university.id,
        departmentId: department?.id || null
    };
}

function normalizeTextForMatch(value = '') {
    return String(value || '')
        .toLocaleLowerCase('tr-TR')
        .replace(/\u0131/g, 'i')
        .replace(/\u011f/g, 'g')
        .replace(/\u00fc/g, 'u')
        .replace(/\u015f/g, 's')
        .replace(/\u00f6/g, 'o')
        .replace(/\u00e7/g, 'c')
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .trim();
}

function normalizeQuestionOptions(rawOptions) {
    let opts = rawOptions;

    if (typeof opts === 'string') {
        try {
            opts = JSON.parse(opts);
        } catch (_) {
            return { options: [], correctIdx: -1, correctLetter: null };
        }
    }

    if (Array.isArray(opts)) {
        const options = opts.map((value) => String(value || '').trim()).filter(Boolean);
        return { options, correctIdx: -1, correctLetter: null };
    }

    if (!opts || typeof opts !== 'object') {
        return { options: [], correctIdx: -1, correctLetter: null };
    }

    const optionMap = {};
    OPTION_KEYS.forEach((key) => {
        const value = opts[key] ?? opts[key.toLowerCase()];
        if (value !== undefined && value !== null && String(value).trim()) {
            optionMap[key] = String(value).trim();
        }
    });

    let options = OPTION_KEYS.filter((key) => optionMap[key]).map((key) => optionMap[key]);

    if (options.length === 0) {
        const arraySource = Array.isArray(opts.options)
            ? opts.options
            : Array.isArray(opts.choices)
                ? opts.choices
                : Array.isArray(opts.answers)
                    ? opts.answers
                    : null;

        if (arraySource) {
            options = arraySource.map((value) => String(value || '').trim()).filter(Boolean);
        } else {
            options = Object.keys(opts)
                .filter((key) => /^\d+$/.test(key))
                .sort((a, b) => Number(a) - Number(b))
                .map((key) => String(opts[key] || '').trim())
                .filter(Boolean);
        }
    }

    let correctIdx = -1;
    let correctLetter = null;
    const correctRaw = opts.correct ?? opts.correct_answer ?? opts.answer ?? opts.correctOption ?? opts.correct_option ?? null;

    if (typeof correctRaw === 'number' && Number.isFinite(correctRaw)) {
        if (correctRaw >= 0 && correctRaw < options.length) {
            correctIdx = correctRaw;
        } else if (correctRaw > 0 && correctRaw <= options.length) {
            correctIdx = correctRaw - 1;
        }
    } else if (typeof correctRaw === 'string') {
        const candidate = correctRaw.trim();
        const upperCandidate = candidate.toUpperCase();
        if (OPTION_KEYS.includes(upperCandidate)) {
            correctIdx = OPTION_KEYS.indexOf(upperCandidate);
        } else {
            correctIdx = options.findIndex((value) => normalizeTextForMatch(value) === normalizeTextForMatch(candidate));
        }
    }

    if (correctIdx >= 0 && correctIdx < OPTION_KEYS.length) {
        correctLetter = OPTION_KEYS[correctIdx];
    }

    return { options, correctIdx, correctLetter };
}

function formatQuestionForClient(questionRow) {
    const normalized = normalizeQuestionOptions(questionRow.options);
    if (normalized.options.length < 2) return null;
    if (normalized.correctIdx < 0 || normalized.correctIdx >= normalized.options.length) return null;

    return {
        id: questionRow.id,
        question_text: questionRow.question_text,
        options: normalized.options,
        correct_idx: normalized.correctIdx,
        explanation: questionRow.explanation || ''
    };
}


// ============================================================
// COMPATIBILITY ROUTES Ã­Â¢Ã¢Ã¢â‚¬Å¡Ã‚Â¬Ã¢Ã¢â€šÂ¬Ã‚Â bridges old frontend API -> V2 backend
// ============================================================

// POST /api/login
router.post('/login', async (req, res) => {
    try {
        const { email, password } = req.body;
        if (!email || !password) return res.status(400).json({ error: 'E-posta ve ÅŸifre gereklidir.' });

        const result = await query('SELECT * FROM users WHERE email = $1', [email]);
        const user = result.rows[0];

        if (!user || !(await bcrypt.compare(password, user.password_hash))) {
            return res.status(401).json({ error: 'GeÃ§ersiz e-posta veya ÅŸifre' });
        }
        if (!user.is_active) return res.status(403).json({ error: 'HesabÃ‡ÂÃ‚Ã‚Â±nÃ‡ÂÃ‚Ã‚Â±z askÃ‡ÂÃ‚Ã‚Â±ya alÃ‡ÂÃ‚Ã‚Â±nmÃ‡ÂÃ‚Ã‚Â±ÅŸ.' });

        const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET, { expiresIn: '24h' });

        await query('UPDATE users SET last_login = NOW() WHERE id = $1', [user.id]);
        delete user.password_hash;

        res.json({ token, user });
    } catch (err) {
        console.error('Login error:', err);
        res.status(500).json({ error: 'GiriÅŸ sÃ‡ÂÃ‚Ã‚Â±rasÃ‡ÂÃ‚Ã‚Â±nda bir hata oluÅŸtu' });
    }
});

// POST /api/register
router.post('/register', async (req, res) => {
    try {
        const { email, password, name, school_key, department_idx } = req.body;
        if (!email || !password) return res.status(400).json({ error: 'E-posta ve ÅŸifre gereklidir.' });

        const regSetting = await query("SELECT value FROM settings WHERE key = 'registration_enabled'").catch(() => ({ rows: [] }));
        const isRegEnabled = String(regSetting.rows[0]?.value || 'true').toLowerCase() !== 'false';
        if (!isRegEnabled) {
            return res.status(403).json({ error: 'Yeni kullanÃ‡ÂÃ‚Ã‚Â±cÃ‡ÂÃ‚Ã‚Â± kaydÃ‡ÂÃ‚Ã‚Â± geÃ§ici olarak kapatÃ‡ÂÃ‚Ã‚Â±lmÃ‡ÂÃ‚Ã‚Â±ÅŸtÃ‡ÂÃ‚Ã‚Â±r.' });
        }

        const checkUser = await query('SELECT id FROM users WHERE email = $1', [email]);
        if (checkUser.rows.length > 0) return res.status(400).json({ error: 'Bu e-posta adresiyle kayÃ‡ÂÃ‚Ã‚Â±tlÃ‡ÂÃ‚Ã‚Â± bir hesap zaten var.' });

        // Split name into first/last
        const parts = (name || '').trim().split(' ');
        const first_name = parts[0] || 'KullanÃ‡ÂÃ‚Ã‚Â±cÃ‡ÂÃ‚Ã‚Â±';
        const last_name = parts.slice(1).join(' ') || '';

        const password_hash = await bcrypt.hash(password, 10);
        const resolvedTargets = await resolveRegistrationTargets(school_key, department_idx);
        const university_id = resolvedTargets.universityId;
        const department_id = resolvedTargets.departmentId;

        const result = await query(`
            INSERT INTO users (email, password_hash, first_name, last_name, university_id, department_id)
            VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, email, first_name, last_name, role
        `, [email, password_hash, first_name, last_name, university_id, department_id]);

        const newUser = result.rows[0];
        const token = jwt.sign({ id: newUser.id, email: newUser.email, role: newUser.role }, JWT_SECRET, { expiresIn: '24h' });

        res.status(201).json({
            token,
            user: { ...newUser, name: `${first_name} ${last_name}`.trim() }
        });
    } catch (err) {
        console.error('Register error:', err);
        res.status(500).json({ error: 'KayÃ‡ÂÃ‚Ã‚Â±t sÃ‡ÂÃ‚Ã‚Â±rasÃ‡ÂÃ‚Ã‚Â±nda bir hata oluÅŸtu' });
    }
});

// GET /api/data/schools Ã­Â¢Ã¢Ã¢â‚¬Å¡Ã‚Â¬Ã¢Ã¢â€šÂ¬Ã‚Â returns university->department->course hierarchy
router.get('/data/schools', async (req, res) => {
    try {
        const result = await query(`
            SELECT
                u.id AS university_id,
                u.name AS university_name,
                COALESCE(u.slug, u.name) AS university_slug,
                d.id AS department_id,
                d.name AS department_name,
                c.id AS course_id,
                c.name AS course_name,
                c.year_number,
                c.semester,
                c.year_label,
                COUNT(DISTINCT e.id) AS exam_count,
                COUNT(q.id) AS question_count
            FROM universities u
            LEFT JOIN departments d ON d.university_id = u.id
            LEFT JOIN courses c ON c.department_id = d.id
            LEFT JOIN exams e ON e.course_id = c.id
            LEFT JOIN questions q ON q.exam_id = e.id
            WHERE u.is_active = true
            GROUP BY u.id, u.name, u.slug, d.id, d.name, c.id, c.name, c.year_number, c.semester, c.year_label
            ORDER BY u.name, d.name, c.year_number NULLS LAST, c.semester NULLS LAST, c.name
        `);

        const payload = {};
        for (const row of result.rows) {
            const schoolKey = buildSchoolKey(row.university_slug || row.university_name || 'school');
            if (!payload[schoolKey]) {
                payload[schoolKey] = {
                    id: row.university_id,
                    key: schoolKey,
                    name: row.university_name,
                    departments: []
                };
            }

            if (!row.department_id) continue;

            let department = payload[schoolKey].departments.find((item) => item.id === row.department_id);
            if (!department) {
                department = {
                    id: row.department_id,
                    name: row.department_name,
                    courses: []
                };
                payload[schoolKey].departments.push(department);
            }

            if (!row.course_id) continue;

            department.courses.push({
                id: row.course_id,
                name: row.course_name,
                year_number: row.year_number,
                semester: row.semester,
                year_label: row.year_label,
                exam_count: Number(row.exam_count || 0),
                question_count: Number(row.question_count || 0)
            });
        }

        res.json(payload);
    } catch (err) {
        console.error('Schools data error:', err);
        res.status(500).json({ error: 'Okul verileri yuklenemedi' });
    }
});

// GET /api/user Ã­Â¢Ã¢Ã¢â‚¬Å¡Ã‚Â¬Ã¢Ã¢â€šÂ¬Ã‚Â returns current user from token
router.get('/user', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });

        const decoded = jwt.verify(token, JWT_SECRET);
        const result = await query('SELECT id, email, first_name, last_name, role, university_id FROM users WHERE id = $1', [decoded.id]);
        if (result.rows.length === 0) return res.status(404).json({ error: 'KullanÃ‡ÂÃ‚Ã‚Â±cÃ‡ÂÃ‚Ã‚Â± bulunamadÃ‡ÂÃ‚Ã‚Â±' });

        const user = result.rows[0];
        user.name = `${user.first_name} ${user.last_name}`.trim();
        res.json({ user });
    } catch (err) {
        res.status(401).json({ error: 'GeÃ§ersiz token' });
    }
});

// GET /api/data/exams Ã­Â¢Ã¢Ã¢â‚¬Å¡Ã‚Â¬Ã¢Ã¢â€šÂ¬Ã‚Â returns exams for user's department with question counts
router.get('/data/exams', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });

        const decoded = jwt.verify(token, JWT_SECRET);
        const userResult = await query('SELECT university_id, department_id FROM users WHERE id = $1', [decoded.id]);
        if (userResult.rows.length === 0) return res.status(404).json({ error: 'Kullanici bulunamadi' });

        const uniId = userResult.rows[0].university_id;
        let deptId = req.query.department_id || userResult.rows[0].department_id;

        if (uniId && !deptId) {
            const depts = await query('SELECT id FROM departments WHERE university_id = $1 ORDER BY name LIMIT 1', [uniId]);
            if (depts.rows.length > 0) deptId = depts.rows[0].id;
        }

        let exams;
        const baseSelect = `
            SELECT
                e.id,
                e.title,
                e.year,
                e.term,
                e.type,
                c.name AS course_name,
                c.year_number AS course_year_number,
                c.semester AS course_semester,
                c.year_label AS course_year_label,
                COUNT(q.id) AS question_count
            FROM exams e
            JOIN courses c ON c.id = e.course_id
            JOIN departments d ON d.id = c.department_id
            LEFT JOIN questions q ON q.exam_id = e.id
        `;
        const groupOrder = `
            GROUP BY e.id, e.title, e.year, e.term, e.type, c.name, c.year_number, c.semester, c.year_label
            HAVING COUNT(q.id) > 0
            ORDER BY c.year_number NULLS LAST, c.semester NULLS LAST, c.name, e.year DESC NULLS LAST, e.term, e.type
        `;

        if (deptId) {
            exams = await query(`${baseSelect} WHERE d.id = $1 ${groupOrder}`, [deptId]);
        } else if (uniId) {
            exams = await query(`${baseSelect} WHERE d.university_id = $1 ${groupOrder}`, [uniId]);
        } else {
            exams = await query(`${baseSelect} ${groupOrder}`);
        }

        res.json(exams.rows.map((row) => ({
            ...row,
            question_count: Number(row.question_count || 0)
        })));
    } catch (err) {
        console.error('Exams data error:', err);
        res.status(500).json({ error: 'Sinav verileri yuklenemedi' });
    }
});

// GET /api/data/departments Ã­Â¢Ã¢Ã¢â‚¬Å¡Ã‚Â¬Ã¢Ã¢â€šÂ¬Ã‚Â returns departments for a university
router.get('/data/departments', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });

        const decoded = jwt.verify(token, JWT_SECRET);
        const userResult = await query('SELECT university_id FROM users WHERE id = $1', [decoded.id]);
        if (userResult.rows.length === 0) return res.status(404).json({ error: 'KullanÃ‡ÂÃ‚Ã‚Â±cÃ‡ÂÃ‚Ã‚Â± bulunamadÃ‡ÂÃ‚Ã‚Â±' });

        const uniId = userResult.rows[0].university_id;
        if (!uniId) return res.json([]);

        const depts = await query('SELECT id, name FROM departments WHERE university_id = $1 ORDER BY name', [uniId]);
        res.json(depts.rows);
    } catch (err) {
        console.error('Departments error:', err);
        res.status(500).json({ error: 'BÃ¶lÃ¼m verileri yÃ¼klenemedi' });
    }
});

// GET /api/quiz/exam/:examId Ã­Â¢Ã¢Ã¢â‚¬Å¡Ã‚Â¬Ã¢Ã¢â€šÂ¬Ã‚Â returns questions for a specific exam
router.get('/quiz/exam/:examId', async (req, res) => {
    try {
        const { examId } = req.params;
        const parsedLimit = Number.parseInt(req.query.limit, 10);
        const params = [examId];
        let limitClause = '';
        if (Number.isFinite(parsedLimit) && parsedLimit > 0) {
            params.push(parsedLimit);
            limitClause = ' LIMIT $2';
        }

        const questions = await query(`
            SELECT id, question_text, options, explanation FROM questions
            WHERE exam_id = $1 ORDER BY id${limitClause}
        `, params);

        const formatted = questions.rows.map(formatQuestionForClient).filter(Boolean);

        res.json(formatted);
    } catch (err) {
        console.error('Exam questions error:', err);
        res.status(500).json({ error: 'SÃ‡ÂÃ‚Ã‚Â±nav sorularÃ‡ÂÃ‚Ã‚Â± yÃ¼klenemedi' });
    }
});
// GET /api/me Ã­Â¢Ã¢Ã¢â‚¬Å¡Ã‚Â¬Ã¢Ã¢â€šÂ¬Ã‚Â returns current user profile + subscription info
router.get('/me', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);
        const result = await query(`
            SELECT u.id, u.email, u.first_name, u.last_name, u.role, u.university_id, u.department_id, u.created_at,
                   uni.name as university_name, uni.slug as university_slug, dep.name as department_name
            FROM users u
            LEFT JOIN universities uni ON uni.id = u.university_id
            LEFT JOIN departments dep ON dep.id = u.department_id
            WHERE u.id = $1
        `, [decoded.id]);
        if (result.rows.length === 0) return res.status(404).json({ error: 'KullanÃ‡ÂÃ‚Ã‚Â±cÃ‡ÂÃ‚Ã‚Â± bulunamadÃ‡ÂÃ‚Ã‚Â±' });
        const user = result.rows[0];
        user.name = `${user.first_name} ${user.last_name}`.trim();
        user.school_key = user.university_slug ? buildSchoolKey(user.university_slug) : (user.university_name ? buildSchoolKey(user.university_name) : null);
        user.department_idx = null;

        if (user.university_id && user.department_id) {
            const deptRows = await query(`
                SELECT id
                FROM departments
                WHERE university_id = $1
                ORDER BY name
            `, [user.university_id]);
            user.department_idx = deptRows.rows.findIndex((row) => row.id === user.department_id);
        }
// Subscription check (active and NOT expired)
        const subCheck = await query(`
            SELECT id, provider, end_date, auto_renew, cancelled_at, customer_portal_url, update_payment_method_url
            FROM subscriptions
            WHERE user_id = $1 AND status = 'active' AND end_date > NOW()
            ORDER BY end_date DESC
            LIMIT 1
        `, [user.id]);
        const hasActiveSubscription = subCheck.rows.length > 0;
        const activeSub = subCheck.rows[0] || null;

        // Subscription details for frontend
        let subscription_end_date = null;
        let subscription_cancelled = false;
        let subscription_days_remaining = 0;
        let subscription_provider = null;
        let subscription_manage_url = null;
        let subscription_update_payment_url = null;
        if (activeSub) {
            subscription_end_date = activeSub.end_date;
            subscription_cancelled = activeSub.cancelled_at !== null || activeSub.auto_renew === false;
            subscription_provider = activeSub.provider || null;
            subscription_manage_url = activeSub.customer_portal_url || null;
            subscription_update_payment_url = activeSub.update_payment_method_url || null;
            const endDate = new Date(activeSub.end_date);
            const now = new Date();
            subscription_days_remaining = Math.max(0, Math.ceil((endDate - now) / (1000 * 60 * 60 * 24)));
        }

        // Today's usage
        const usageResult = await query(`SELECT COALESCE(SUM(seconds_used), 0) as total FROM usage_log WHERE user_id = $1 AND DATE(created_at) = CURRENT_DATE`, [user.id]).catch(() => ({ rows: [{ total: 0 }] }));
        const todayUsage = parseInt(usageResult.rows[0]?.total || 0);

        // Trial seconds from settings
        const settingsResult = await query("SELECT value FROM settings WHERE key = 'trial_seconds'").catch(() => ({ rows: [] }));
        const trialSeconds = parseInt(settingsResult.rows[0]?.value || 600);

        res.json({ user, hasActiveSubscription, trialSeconds, todayUsage, subscription_end_date, subscription_cancelled, subscription_days_remaining, subscription_provider, subscription_manage_url, subscription_update_payment_url });
    } catch (err) {
        console.error('Me error:', err);
        res.status(401).json({ error: 'GeÃ§ersiz token' });
    }
});

// POST /api/subscription/cancel Ã­Â¢Ã¢Ã¢â‚¬Å¡Ã‚Â¬Ã¢Ã¢â€šÂ¬Ã‚Â soft cancel (keeps active until expiry)
// POST /api/subscription/cancel â€” subscription management entrypoint
router.post('/subscription/cancel', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);

        const subResult = await query(`
            SELECT id, provider, provider_subscription_id, end_date
            FROM subscriptions
            WHERE user_id = $1 AND status = 'active' AND end_date > NOW()
            ORDER BY end_date DESC
            LIMIT 1
        `, [decoded.id]);
        if (subResult.rows.length === 0) {
            return res.status(404).json({ error: 'Aktif abonelik bulunamadÄ±.' });
        }

        const activeSub = subResult.rows[0];
        if (activeSub.provider === 'lemon_squeezy') {
            if (!activeSub.provider_subscription_id) {
                return res.status(409).json({ error: 'Abonelik sa\u011flay\u0131c\u0131 kimli\u011fi bulunamad\u0131. L\u00fctfen destek ile ileti\u015fime ge\u00e7in.' });
            }

            await cancelLemonSubscription(activeSub.provider_subscription_id);
        }

        await query(`UPDATE subscriptions SET auto_renew = false, cancelled_at = COALESCE(cancelled_at, NOW()) WHERE id = $1`, [activeSub.id]);
        res.json({ success: true, message: 'Abonelik iptal edildi. Eri\u015fiminiz s\u00fcre sonuna kadar devam edecek, sonras\u0131nda yenileme yap\u0131lmayacak ve tekrar \u00fccret al\u0131nmayacak.' });
    } catch (err) {
        console.error('Cancel subscription error:', err);
        res.status(500).json({ error: 'Abonelik iptal edilemedi.' });
    }
});


// GET /api/data/settings Ã­Â¢Ã¢Ã¢â‚¬Å¡Ã‚Â¬Ã¢Ã¢â€šÂ¬Ã‚Â returns monthly price and trial settings
router.get('/data/settings', async (req, res) => {
    try {
        const result = await query("SELECT key, value FROM settings WHERE key IN ('monthly_price', 'trial_seconds', 'site_name', 'maintenance_mode', 'registration_enabled', 'max_daily_questions', 'site_logo_url', 'site_favicon_url')").catch(() => ({ rows: [] }));
        const settings = {};
        result.rows.forEach(r => { settings[r.key] = r.value; });
        res.json({
            monthly_price: settings.monthly_price || '49.99',
            trial_seconds: parseInt(settings.trial_seconds || 600),
            site_name: settings.site_name || 'AÃ§Ã‡ÂÃ‚Ã‚Â±k ve Uzaktan Akademi',
            maintenance_mode: settings.maintenance_mode || 'false',
            registration_enabled: settings.registration_enabled || 'true',
            max_daily_questions: settings.max_daily_questions || '100',
            site_logo_url: settings.site_logo_url || '',
            site_favicon_url: settings.site_favicon_url || ''
        });
    } catch (err) {
        res.json({
            monthly_price: '49.99',
            trial_seconds: 600,
            site_name: 'AÃ§Ã‡ÂÃ‚Ã‚Â±k ve Uzaktan Akademi',
            maintenance_mode: 'false',
            registration_enabled: 'true',
            max_daily_questions: '100',
            site_logo_url: '',
            site_favicon_url: ''
        });
    }
});

// POST /api/quiz/answer Ã­Â¢Ã¢Ã¢â‚¬Å¡Ã‚Â¬Ã¢Ã¢â€šÂ¬Ã‚Â answer a question
router.post('/quiz/answer', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);
        const { question_id, selected_idx } = req.body;

        // Get question
        const qResult = await query('SELECT id, question_text, options, explanation FROM questions WHERE id = $1', [question_id]);
        if (qResult.rows.length === 0) return res.status(404).json({ error: 'Soru bulunamadÃ‡ÂÃ‚Ã‚Â±' });
        const q = qResult.rows[0];
        const normalized = normalizeQuestionOptions(q.options);
        if (normalized.options.length < 2 || normalized.correctIdx < 0) {
            return res.status(422).json({ error: 'Soru se?enekleri bozuk. Bu soru tekrar i?lenecek.' });
        }
        const correctLetter = normalized.correctLetter;
        const correctIdx = normalized.correctIdx;
        const isCorrect = selected_idx === correctIdx;

        // Get course name for the question
        const courseResult = await query(`
            SELECT c.name FROM courses c JOIN exams e ON e.course_id = c.id JOIN questions q ON q.exam_id = e.id WHERE q.id = $1
        `, [question_id]);
        const courseName = courseResult.rows[0]?.name || '';

        // Save attempt
        await query(`
            INSERT INTO user_answers (user_id, question_id, selected_idx, correct_idx, is_correct, course_name)
            VALUES ($1, $2, $3, $4, $5, $6)
        `, [decoded.id, question_id, selected_idx, correctIdx, isCorrect, courseName]).catch(() => { });

        res.json({
            correct: isCorrect,
            correct_idx: correctIdx,
            explanation: q.explanation || (isCorrect ? '' : `DoÃ‡ÂÃƒâ€¦Ã‚Â¸ru cevap: ${correctLetter}`)
        });
    } catch (err) {
        console.error('Answer error:', err);
        res.status(500).json({ error: 'Cevap kaydedilemedi' });
    }
});

// GET /api/quiz/mistakes Ã­Â¢Ã¢Ã¢â‚¬Å¡Ã‚Â¬Ã¢Ã¢â€šÂ¬Ã‚Â wrong answers
router.get('/quiz/mistakes', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);

        const result = await query(`
            SELECT ua.question_id, ua.selected_idx, ua.correct_idx, ua.course_name, ua.answered_at,
                   q.question_text, q.options
            FROM user_answers ua
            JOIN questions q ON q.id = ua.question_id
            WHERE ua.user_id = $1 AND ua.is_correct = false
            ORDER BY ua.answered_at DESC LIMIT 50
        `, [decoded.id]);

        const mistakes = result.rows.map(m => {
            const normalized = normalizeQuestionOptions(m.options);
            return {
                question_id: m.question_id,
                question_text: m.question_text,
                options: normalized.options,
                selected_idx: m.selected_idx,
                correct_idx: m.correct_idx,
                course_name: m.course_name,
                answered_at: m.answered_at
            };
        }).filter(m => m.options.length >= 2);
        res.json(mistakes);
    } catch (err) {
        console.error('Mistakes error:', err);
        res.json([]);
    }
});

// GET /api/quiz/mistakes/review Ã­Â¢Ã¢Ã¢â‚¬Å¡Ã‚Â¬Ã¢Ã¢â€šÂ¬Ã‚Â get wrong answers as quiz questions
router.get('/quiz/mistakes/review', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);
        const limit = req.query.limit || 10;

        const result = await query(`
            SELECT DISTINCT ON (ua.question_id) q.id, q.question_text, q.options, q.explanation
            FROM user_answers ua JOIN questions q ON q.id = ua.question_id
            WHERE ua.user_id = $1 AND ua.is_correct = false
            ORDER BY ua.question_id, ua.answered_at DESC LIMIT $2
        `, [decoded.id, limit]);

        const formatted = result.rows.map(formatQuestionForClient).filter(Boolean);
        res.json(formatted);
    } catch (err) {
        console.error('Mistakes review error:', err);
        res.json([]);
    }
});

// GET /api/quiz/questions Ã­Â¢Ã¢Ã¢â‚¬Å¡Ã‚Â¬Ã¢Ã¢â€šÂ¬Ã‚Â random questions fallback
router.get('/quiz/questions', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);
        const limit = req.query.limit || 10;

        const userResult = await query('SELECT university_id FROM users WHERE id = $1', [decoded.id]);
        const uniId = userResult.rows[0]?.university_id;

        let questions;
        if (uniId) {
            questions = await query(`
                SELECT q.id, q.question_text, q.options, q.explanation FROM questions q
                JOIN exams e ON e.id = q.exam_id JOIN courses c ON c.id = e.course_id
                JOIN departments d ON d.id = c.department_id
                WHERE d.university_id = $1 ORDER BY RANDOM() LIMIT $2
            `, [uniId, limit]);
        } else {
            questions = await query('SELECT id, question_text, options, explanation FROM questions ORDER BY RANDOM() LIMIT $1', [limit]);
        }

        const formatted = questions.rows.map(formatQuestionForClient).filter(Boolean);
        res.json(formatted);
    } catch (err) {
        console.error('Questions error:', err);
        res.json([]);
    }
});

// POST /api/usage/tick Ã­Â¢Ã¢Ã¢â‚¬Å¡Ã‚Â¬Ã¢Ã¢â€šÂ¬Ã‚Â track usage time
router.post('/usage/tick', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);

        // Check subscription
        const subCheck = await query(`SELECT id FROM subscriptions WHERE user_id = $1 AND status = 'active' AND end_date > NOW()`, [decoded.id]);
        if (subCheck.rows.length > 0) return res.json({ unlimited: true });

        // Log usage (30 seconds per tick)
        await query(`INSERT INTO usage_log (user_id, seconds_used) VALUES ($1, 30)`, [decoded.id]).catch(() => { });

        // Check total usage today
        const usageResult = await query(`SELECT COALESCE(SUM(seconds_used), 0) as total FROM usage_log WHERE user_id = $1 AND DATE(created_at) = CURRENT_DATE`, [decoded.id]);
        const totalUsed = parseInt(usageResult.rows[0]?.total || 0);

        const settingsResult = await query("SELECT value FROM settings WHERE key = 'trial_seconds'").catch(() => ({ rows: [] }));
        const trialSeconds = parseInt(settingsResult.rows[0]?.value || 600);

        if (totalUsed >= trialSeconds) {
            return res.status(402).json({ error: 'GÃ¼nlÃ¼k Ã¼cretsiz kullanÃ‡ÂÃ‚Ã‚Â±m sÃ¼reniz doldu.' });
        }

        res.json({ used: totalUsed, remaining: trialSeconds - totalUsed });
    } catch (err) {
        console.error('Usage tick error:', err);
        res.json({ used: 0, remaining: 600 });
    }
});

// GET /api/analytics Ã­Â¢Ã¢Ã¢â‚¬Å¡Ã‚Â¬Ã¢Ã¢â€šÂ¬Ã‚Â performance stats
router.get('/analytics', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);

        const overall = await query(`
            SELECT COUNT(*) as total, SUM(CASE WHEN is_correct THEN 1 ELSE 0 END) as correct FROM user_answers WHERE user_id = $1
        `, [decoded.id]);
        const total = parseInt(overall.rows[0]?.total || 0);
        const correct = parseInt(overall.rows[0]?.correct || 0);
        const wrong = total - correct;
        const rate = total > 0 ? Math.round((correct / total) * 100) : 0;

        const daily = await query(`
            SELECT DATE(answered_at)::text as day, COUNT(*) as total, SUM(CASE WHEN is_correct THEN 1 ELSE 0 END) as correct
            FROM user_answers WHERE user_id = $1 AND answered_at >= CURRENT_DATE - INTERVAL '7 days'
            GROUP BY DATE(answered_at) ORDER BY DATE(answered_at)
        `, [decoded.id]);

        const perCourse = await query(`
            SELECT course_name, COUNT(*) as total, SUM(CASE WHEN is_correct THEN 1 ELSE 0 END) as correct
            FROM user_answers WHERE user_id = $1 GROUP BY course_name ORDER BY total DESC LIMIT 10
        `, [decoded.id]);

        res.json({
            overall: { total, correct, wrong, rate },
            daily: daily.rows,
            perCourse: perCourse.rows
        });
    } catch (err) {
        console.error('Analytics error:', err);
        res.json({ overall: { total: 0, correct: 0, wrong: 0, rate: 0 }, daily: [], perCourse: [] });
    }
});

// POST /api/user/change-password
router.post('/user/change-password', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);
        const { currentPassword, newPassword } = req.body;
        if (!currentPassword || !newPassword) return res.json({ error: 'TÃ¼m alanlarÃ‡ÂÃ‚Ã‚Â± doldurun.' });
        if (newPassword.length < 6) return res.json({ error: 'Yeni ÅŸifre en az 6 karakter olmalÃ‡ÂÃ‚Ã‚Â±.' });
        const userResult = await query('SELECT password_hash FROM users WHERE id = $1', [decoded.id]);
        if (!userResult.rows.length) return res.json({ error: 'KullanÃ‡ÂÃ‚Ã‚Â±cÃ‡ÂÃ‚Ã‚Â± bulunamadÃ‡ÂÃ‚Ã‚Â±.' });
        const valid = await bcrypt.compare(currentPassword, userResult.rows[0].password_hash);
        if (!valid) return res.json({ error: 'Mevcut ÅŸifre yanlÃ‡ÂÃ‚Ã‚Â±ÅŸ.' });
        const newHash = await bcrypt.hash(newPassword, 10);
        await query('UPDATE users SET password_hash = $1 WHERE id = $2', [newHash, decoded.id]);
        res.json({ success: true });
    } catch (err) {
        console.error('Change password error:', err);
        res.json({ error: 'Ã‡Â¦Ã‚Ã‚Âifre deÃ‡ÂÃƒâ€¦Ã‚Â¸iÅŸtirilemedi.' });
    }
});

// POST /api/feedback
router.post('/feedback', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);
        const { subject, message } = req.body;
        if (!message?.trim()) return res.json({ error: 'Mesaj boÅŸ olamaz.' });
        const userResult = await query('SELECT email, first_name, last_name FROM users WHERE id = $1', [decoded.id]);
        const user = userResult.rows[0];
        const senderName = user ? `${user.first_name} ${user.last_name}`.trim() : 'Anonim';
        const senderEmail = user?.email || '';
        await query(`INSERT INTO contact_messages (sender_name, sender_email, subject, message) VALUES ($1, $2, $3, $4)`,
            [senderName, senderEmail, subject || 'Geri Bildirim', message]);
        res.json({ success: true });
    } catch (err) {
        console.error('Feedback error:', err);
        res.json({ error: 'Geri bildirim gÃ¶nderilemedi.' });
    }
});

function pickFirstDate(...values) {
    for (const value of values) {
        if (!value) continue;
        const parsed = new Date(value);
        if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
    }
    return null;
}

async function resolveUserIdForWebhook(customData, email) {
    if (customData?.user_id) return String(customData.user_id);
    if (!email) return null;
    const result = await query('SELECT id FROM users WHERE email = $1 LIMIT 1', [email]);
    return result.rows[0]?.id || null;
}

async function upsertLemonSubscription({ userId, subscriptionId, attributes, eventName }) {
    if (!userId || !subscriptionId) return;

    const status = eventName === 'subscription_cancelled'
        ? 'cancelled'
        : eventName === 'subscription_expired'
            ? 'expired'
            : (attributes.status || 'active');

    const endDate = pickFirstDate(attributes.renews_at, attributes.ends_at, attributes.trial_ends_at);
    const startDate = pickFirstDate(attributes.created_at, attributes.updated_at, new Date().toISOString());
    const cancelledAt = pickFirstDate(attributes.cancelled_at, eventName === 'subscription_cancelled' ? new Date().toISOString() : null);
    const autoRenew = !(eventName === 'subscription_cancelled' || eventName === 'subscription_expired' || attributes.cancelled === true || attributes.status === 'cancelled');
    const variantId = attributes.variant_id ? String(attributes.variant_id) : null;
    const orderId = attributes.order_id ? String(attributes.order_id) : null;
    const customerId = attributes.customer_id ? String(attributes.customer_id) : null;
    const updatePaymentMethodUrl = attributes.urls?.update_payment_method || null;
    const customerPortalUrl = attributes.urls?.customer_portal || null;

    const existing = await query(
        'SELECT id FROM subscriptions WHERE provider = $1 AND provider_subscription_id = $2 LIMIT 1',
        ['lemon_squeezy', String(subscriptionId)]
    );

    if (existing.rows.length) {
        await query(`
            UPDATE subscriptions
            SET user_id = $1,
                plan = $2,
                status = $3,
                start_date = COALESCE($4, start_date),
                end_date = COALESCE($5, end_date),
                auto_renew = $6,
                cancelled_at = $7,
                provider_variant_id = COALESCE($8, provider_variant_id),
                provider_order_id = COALESCE($9, provider_order_id),
                provider_customer_id = COALESCE($10, provider_customer_id),
                update_payment_method_url = COALESCE($11, update_payment_method_url),
                customer_portal_url = COALESCE($12, customer_portal_url)
            WHERE id = $13
        `, [
            userId,
            'premium',
            status,
            startDate,
            endDate,
            autoRenew,
            cancelledAt,
            variantId,
            orderId,
            customerId,
            updatePaymentMethodUrl,
            customerPortalUrl,
            existing.rows[0].id
        ]);
        return;
    }

    await query(`
        INSERT INTO subscriptions (
            user_id, plan, status, start_date, end_date, auto_renew, cancelled_at,
            provider, provider_subscription_id, provider_variant_id, provider_order_id,
            provider_customer_id, update_payment_method_url, customer_portal_url
        )
        VALUES ($1, 'premium', $2, $3, $4, $5, $6, 'lemon_squeezy', $7, $8, $9, $10, $11, $12)
    `, [
        userId,
        status,
        startDate,
        endDate,
        autoRenew,
        cancelledAt,
        String(subscriptionId),
        variantId,
        orderId,
        customerId,
        updatePaymentMethodUrl,
        customerPortalUrl
    ]);
}

async function recordLemonPayment({ userId, orderId, subscriptionId, customerId, checkoutId, attributes, eventName }) {
    if (!userId || !orderId) return;

    const amount = attributes.total ?? attributes.subtotal ?? attributes.first_order_total ?? attributes.grand_total ?? '';
    const currency = attributes.currency || attributes.currency_code || 'USD';
    const providerStatus = attributes.status || 'paid';
    const existing = await query(
        'SELECT id FROM payments WHERE provider = $1 AND provider_order_id = $2 LIMIT 1',
        ['lemon_squeezy', String(orderId)]
    );

    if (existing.rows.length) {
        await query(`
            UPDATE payments
            SET user_id = $1,
                provider_subscription_id = COALESCE($2, provider_subscription_id),
                provider_customer_id = COALESCE($3, provider_customer_id),
                checkout_id = COALESCE($4, checkout_id),
                paid_price = $5,
                currency = $6,
                status = 'SUCCESS',
                provider_status = $7,
                event_name = $8
            WHERE id = $9
        `, [
            userId,
            subscriptionId,
            customerId,
            checkoutId,
            String(amount),
            currency,
            providerStatus,
            eventName,
            existing.rows[0].id
        ]);
        return;
    }

    await query(`
        INSERT INTO payments (
            user_id, iyzi_payment_id, paid_price, currency, status, provider,
            provider_order_id, provider_subscription_id, checkout_id,
            provider_customer_id, provider_status, event_name
        )
        VALUES ($1, $2, $3, $4, 'SUCCESS', 'lemon_squeezy', $5, $6, $7, $8, $9, $10)
    `, [
        userId,
        `lemon_order_${orderId}`,
        String(amount),
        currency,
        String(orderId),
        subscriptionId,
        checkoutId,
        customerId,
        providerStatus,
        eventName
    ]);
}

// POST /api/payment/initialize â€”Â Lemon Squeezy hosted checkout
router.post('/payment/initialize', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });

        const decoded = jwt.verify(token, JWT_SECRET);
        const userResult = await query('SELECT id, email, first_name, last_name FROM users WHERE id = $1', [decoded.id]);
        if (!userResult.rows.length) return res.status(404).json({ error: 'KullanÄ±cÄ± bulunamadÄ±' });

        const user = userResult.rows[0];
        const fullName = `${user.first_name || ''} ${user.last_name || ''}`.trim() || 'Meddoc KullanÄ±cÄ±sÄ±';
        const baseUrl = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
        const redirectUrl = `${baseUrl}/?checkout=success`;
        const checkout = await createCheckout({
            email: user.email,
            name: fullName,
            userId: user.id,
            redirectUrl
        });

        const checkoutUrl = checkout?.attributes?.url;
        if (!checkoutUrl) {
            return res.status(502).json({ error: 'Checkout URL alÄ±namadÄ±.' });
        }

        res.json({
            status: 'success',
            provider: 'lemon_squeezy',
            checkoutUrl
        });
    } catch (err) {
        let statusCode = err.statusCode || err.response?.status || 500;
        if (statusCode === 401) statusCode = 502; // Preserve frontend session by not returning 401 on external auth error
        const details = err.response?.data?.errors?.[0]?.detail || err.message;
        console.error('Lemon checkout init error:', details);
        res.status(statusCode).json({ error: 'Ã–deme baÅŸlatÄ±lamadÄ±', details });
    }
});

// POST /api/payment/webhook â€”Â Lemon Squeezy webhook
router.post('/payment/webhook', async (req, res) => {
    try {
        verifyWebhookSignature(req.rawBody || JSON.stringify(req.body || {}), req.headers['x-signature']);

        const eventName = req.body?.meta?.event_name || req.headers['x-event-name'] || '';
        const attributes = req.body?.data?.attributes || {};
        const customData = req.body?.meta?.custom_data || attributes.custom_data || {};
        const subscriptionId = req.body?.data?.type === 'subscriptions'
            ? String(req.body.data.id)
            : (attributes.subscription_id ? String(attributes.subscription_id) : null);
        const orderId = req.body?.data?.type === 'orders'
            ? String(req.body.data.id)
            : (attributes.order_id ? String(attributes.order_id) : null);
        const checkoutId = attributes.checkout_id ? String(attributes.checkout_id) : null;
        const customerId = attributes.customer_id ? String(attributes.customer_id) : null;
        const email = attributes.user_email || attributes.customer_email || attributes.email || null;
        const userId = await resolveUserIdForWebhook(customData, email);

        if (!userId) {
            console.warn('Lemon webhook user match failed:', eventName, email, customData);
            return res.status(202).json({ received: true, matched: false });
        }

        if (eventName.startsWith('subscription_')) {
            await upsertLemonSubscription({ userId, subscriptionId, attributes, eventName });
        }

        if (eventName === 'order_created' || eventName === 'subscription_payment_success' || eventName === 'subscription_payment_failed') {
            await recordLemonPayment({ userId, orderId, subscriptionId, customerId, checkoutId, attributes, eventName });
        }

        res.json({ received: true });
    } catch (err) {
        const statusCode = err.statusCode || 500;
        console.error('Lemon webhook error:', err.message);
        res.status(statusCode).json({ error: 'Webhook iÅŸlenemedi' });
    }
});

// POST /api/forgot-password
router.post('/forgot-password', async (req, res) => {
    try {
        const { email } = req.body;
        if (!email) return res.json({ error: 'E-posta gerekli.' });
        const userResult = await query('SELECT id, email FROM users WHERE email = $1', [email]);
        if (!userResult.rows.length) {
            // Don't reveal if email exists or not (security best practice)
            return res.json({ message: 'EÃ‡ÂÃƒâ€¦Ã‚Â¸er bu e-posta kayÃ‡ÂÃ‚Ã‚Â±tlÃ‡ÂÃ‚Ã‚Â±ysa, ÅŸifre sÃ‡ÂÃ‚Ã‚Â±fÃ‡ÂÃ‚Ã‚Â±rlama baÃ‡ÂÃƒâ€¦Ã‚Â¸lantÃ‡ÂÃ‚Ã‚Â±sÃ‡ÂÃ‚Ã‚Â± gÃ¶nderildi.' });
        }
        // Generate temporary password
        const crypto = require('crypto');
        const tempPassword = crypto.randomBytes(4).toString('hex');
        const tempHash = await bcrypt.hash(tempPassword, 10);
        await query('UPDATE users SET password_hash = $1 WHERE email = $2', [tempHash, email]);
        // In production, send email with temp password
        console.log(`[FORGOT PASSWORD] ${email} -> GeÃ§ici ÅŸifre: ${tempPassword}`);
        res.json({ message: `GeÃ§ici ÅŸifre oluÅŸturuldu. (Konsola yazdÃ‡ÂÃ‚Ã‚Â±rÃ‡ÂÃ‚Ã‚Â±ldÃ‡ÂÃ‚Ã‚Â±: ${tempPassword})` });
    } catch (err) {
        console.error('Forgot password error:', err);
        res.json({ error: 'Ã‡Â¦Ã‚Ã‚Âifre sÃ‡ÂÃ‚Ã‚Â±fÃ‡ÂÃ‚Ã‚Â±rlanamadÃ‡ÂÃ‚Ã‚Â±.' });
    }
});

module.exports = router;




