const { accessEnd } = require('../../services/premium-access');
﻿const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { suspendedAccount } = require('../../middleware/v2/account-access');
const adminAccess = require('../../services/admin-access');
const crypto = require('crypto');
const { domainToASCII, domainToUnicode } = require('node:url');
const { query, pool } = require('../../db-v2');
const { hasMailConfig, sendPasswordResetEmail } = require('../../services/email');
const { getSandboxPremium } = require('../../services/sandbox-premium');
const { getConfig: getIyzicoConfig } = require('../../services/iyzico');
const { authMiddleware } = require('../../middleware/v2/auth');
const { buildQuestionCamp } = require('../../services/question-camp');
const { config } = require('../../config');
const {
    createAdminTwoFactorChallenge,
    verifyAdminTwoFactorChallenge,
    verifyTotpToken,
    writeAdminAuditLog
} = require('../../services/admin-security');

const { getQuestionPresentation } = require('../../services/question-blocks');
const {normalizeStoredQuestion}=require('../../services/question-presentation');
const FREE_DAILY_QUESTIONS = 10;
async function dailyQuizStats(db, userId) {
    const { rows } = await db.query(`
        SELECT count(*)::int AS answered, count(*) FILTER (WHERE NOT is_correct)::int AS wrong
        FROM user_answers WHERE user_id=$1
          AND answered_at >= (date_trunc('day', NOW() AT TIME ZONE 'Europe/Istanbul') AT TIME ZONE 'Europe/Istanbul')
    `, [userId]);
    const { answered, wrong } = rows[0];
    return { answered, wrong, limit: FREE_DAILY_QUESTIONS, remaining: Math.max(0, FREE_DAILY_QUESTIONS-answered) };
}

const JWT_SECRET = config.jwtSecret;
const OPTION_KEYS = ['A', 'B', 'C', 'D', 'E'];

function buildSchoolKey(value = '') {
    return String(value || 'school').toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}

function generateTemporaryPassword(length = 10) {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    const bytes = crypto.randomBytes(length);
    let output = '';
    for (let i = 0; i < length; i += 1) {
        output += alphabet[bytes[i] % alphabet.length];
    }
    return output;
}

function createSessionToken(user, adminMfa = false) {
    return jwt.sign(
        { id: user.id, email: user.email, role: user.role, ...(adminMfa ? { admin_mfa: true } : {}) },
        JWT_SECRET,
        { expiresIn: user.role === 'admin' ? '12h' : '24h' }
    );
}

async function ensureFavoritesTable() {
    await query(`
        CREATE TABLE IF NOT EXISTS user_favorites (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            item_type VARCHAR(20) NOT NULL CHECK (item_type IN ('course', 'exam')),
            item_key TEXT NOT NULL,
            item_label TEXT,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
            UNIQUE(user_id, item_type, item_key)
        );
    `);

    await query(`
        CREATE INDEX IF NOT EXISTS idx_user_favorites_user_created
        ON user_favorites(user_id, created_at DESC);
    `);
}

async function resolveRegistrationTargets(schoolKey, departmentIdx) {
    if (!schoolKey) return { universityId: null, departmentId: null };

    const universities = await query(`
        SELECT id, name, key, slug
        FROM universities
        WHERE is_active = true
        ORDER BY name
    `);

    const university = universities.rows.find((row) => (
        buildSchoolKey(row.key || row.slug || row.name) === schoolKey
        || buildSchoolKey(row.slug || row.name) === schoolKey
    ));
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

    if (opts && typeof opts === 'object' && !Array.isArray(opts)) {
        const optionKeys = OPTION_KEYS.filter(key => {const value=opts[`option_${key.toLowerCase()}`] ?? opts[key] ?? opts[key.toLowerCase()];return value != null && String(value).trim();});
        const directOptions = optionKeys.map(key => opts[`option_${key.toLowerCase()}`] ?? opts[key] ?? opts[key.toLowerCase()]);
        if (directOptions.length > 0) {
            const correctLetter = String(opts.correct_option || opts.correctOption || '').toUpperCase();
            return {
                options: directOptions.map((value) => String(value).trim()),
                correctIdx: optionKeys.indexOf(correctLetter),
                correctLetter: OPTION_KEYS.includes(correctLetter) ? correctLetter : null
            };
        }
    }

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
    const normalized = normalizeStoredQuestion(questionRow);
    const presentation = getQuestionPresentation(questionRow.source_content);

    return {
        id: questionRow.id,
        question_text: questionRow.question_text,
        options: normalized.options,
        option_labels: normalized.labels,
        source_media: presentation.media,
        question_blocks: presentation.question,
        option_blocks: presentation.options,
        answer_known: normalized.answerKnown,
        source_note: questionRow.source_content?.retained_from_previous_source ? 'Kaynağın önceki aktarımından korunmuş soru; güncel puanlamaya katılmaz.' : '',
        explanation: ''
    };
}

function formatSemesterLabel(semester) {
    return {
        guz: 'Güz',
        bahar: 'Bahar',
        yaz: 'Yaz'
    }[semester] || '';
}

function formatExamTypeLabel(examType) {
    return {
        vize: 'Vize',
        final: 'Final',
        butunleme: 'Bütünleme',
        tek_ders: 'Tek Ders',
        yaz_okulu: 'Yaz Okulu',
        diger: 'Diğer'
    }[examType] || 'Diğer';
}

function buildExamCompatRow(row) {
    return {
        id: row.id,
        title: row.title,
        year: row.exam_year_label,
        term: row.course_year_label || `${row.course_year_number || ''}. Yıl ${formatSemesterLabel(row.course_semester)}`.trim(),
        type: formatExamTypeLabel(row.exam_type),
        exam_type: row.exam_type,
        course_name: row.course_name,
        course_year_number: row.course_year_number,
        course_semester: row.course_semester,
        course_year_label: row.course_year_label,
        question_count: Number(row.question_count || 0)
    };
}

function resolveReviewSchedule(state = 'repeat', repetitionCount = 0) {
    const normalizedState = ['learned', 'unsure', 'repeat'].includes(state) ? state : 'repeat';
    if (normalizedState === 'learned') {
        const learnedSteps = [3, 7, 14, 30];
        return learnedSteps[Math.min(repetitionCount, learnedSteps.length - 1)];
    }
    if (normalizedState === 'unsure') {
        return repetitionCount > 1 ? 3 : 1;
    }
    return 0;
}

function buildStudyCommentary(summary = {}) {
    const messages = [];
    if ((summary.longest_wrong_streak || 0) >= 3) {
        messages.push('Aynı akışta seri yanlışlar yaptın; zorlandığın sorularda tempoyu düşür.');
    }
    if ((summary.easy_mistakes || 0) > 0) {
        messages.push('Kolay sayılabilecek sorularda hata var; hız yerine dikkat odağını artır.');
    }
    if ((summary.last_segment_accuracy || 0) + 15 < (summary.overall_accuracy || 0)) {
        messages.push('Oturumun son bölümünde performans düştü; daha kısa bloklarla çalışmayı dene.');
    }
    if ((summary.avg_time_spent || 0) > 45) {
        messages.push('Soru başına süre yüksek; karar vermekte zorlandığın konuları tekrar et.');
    }
    if (messages.length === 0) {
        messages.push('Ritmin dengeli gidiyor; aynı zorluk seviyesinde devam edebilirsin.');
    }
    return messages.slice(0, 3);
}


// ============================================================
// COMPATIBILITY ROUTES - bridges old frontend API -> V2 backend
// ============================================================

// POST /api/login
router.post('/login', async (req, res) => {
    try {
        const email = String(req.body?.email || '').trim().toLowerCase();
        const password = String(req.body?.password || '').trim();
        if (!email || !password) return res.status(400).json({ error: 'E-posta ve \u015fifre gereklidir.' });

        const result = await query('SELECT * FROM users WHERE LOWER(email) = $1', [email]);
        const user = result.rows[0];

        if (user?.role === 'admin') {
            if (!user.is_active) return suspendedAccount(res);
            if (adminAccess.hasGate(req) && await adminAccess.recoverAdmin(req, res, user, password)) return;
        }

        if (!user || !(await bcrypt.compare(password, user.password_hash))) {
            if (user?.role === 'admin') {
                await adminAccess.failedPassword(req);
                await writeAdminAuditLog({
                    req,
                    adminUserId: user.id,
                    action: 'admin_login_failed',
                    targetType: 'auth',
                    targetId: user.id,
                    metadata: { reason: 'invalid_password' },
                    statusCode: 401
                });
            }
            return res.status(401).json({ error: 'Ge\u00e7ersiz e-posta veya \u015fifre' });
        }
        if (!user.is_active) {
            if (user.role === 'admin') {
                await writeAdminAuditLog({
                    req,
                    adminUserId: user.id,
                    action: 'admin_login_blocked',
                    targetType: 'auth',
                    targetId: user.id,
                    metadata: { reason: 'inactive_account' },
                    statusCode: 403
                });
            }
            return suspendedAccount(res);
        }

        if (user.role === 'admin' && user.admin_two_factor_enabled && user.admin_two_factor_secret) {
            await writeAdminAuditLog({
                req,
                adminUserId: user.id,
                action: 'admin_login_requires_2fa',
                targetType: 'auth',
                targetId: user.id,
                statusCode: 200
            });
            return res.json({
                requires_two_factor: true,
                two_factor_token: createAdminTwoFactorChallenge(user)
            });
        }

        const token = createSessionToken(user);

        if (user.role === 'admin') await adminAccess.clearFailedPasswords(req);

        await query('UPDATE users SET last_login = NOW() WHERE id = $1', [user.id]);
        if (user.role === 'admin') {
            await writeAdminAuditLog({
                req,
                adminUserId: user.id,
                action: 'admin_login_success',
                targetType: 'auth',
                targetId: user.id,
                statusCode: 200
            });
        }
        const {id, first_name, last_name, role, university_id, department_id} = user;
        res.json({ token, user: {id, email: user.email, first_name, last_name, role, university_id, department_id} });
    } catch (err) {
        console.error('Login error:', err);
        res.status(500).json({ error: 'Giri\u015f s\u0131ras\u0131nda bir hata olu\u015ftu' });
    }
});

router.post('/login/verify-2fa', async (req, res) => {
    try {
        const challengeToken = String(req.body?.two_factor_token || '').trim();
        const otp = String(req.body?.otp || '').replace(/\D/g, '');

        if (!challengeToken || !otp) {
            return res.status(400).json({ error: '2FA dogrulamasi icin token ve kod gereklidir.' });
        }

        let challenge;
        try {
            challenge = verifyAdminTwoFactorChallenge(challengeToken);
        } catch {
            return res.status(403).json({ error: '2FA oturumu gecersiz veya suresi dolmus.' });
        }

        const result = await query(`
            SELECT id, email, first_name, last_name, role, is_active, admin_two_factor_enabled, admin_two_factor_secret
            FROM users
            WHERE id = $1 AND role = 'admin'
            LIMIT 1
        `, [challenge.id]);
        const user = result.rows[0];

        if (!user || !user.is_active) {
            return res.status(403).json({ error: 'Admin hesabi kullanilamaz durumda.' });
        }
        if (!await adminAccess.requireGate(req, res)) return;
        if (!user.admin_two_factor_enabled || !user.admin_two_factor_secret) {
            return res.status(400).json({ error: 'Bu admin hesabi icin 2FA etkin degil.' });
        }
        if (!verifyTotpToken(user.admin_two_factor_secret, otp)) {
            await adminAccess.failedPassword(req);
            await writeAdminAuditLog({
                req,
                adminUserId: user.id,
                action: 'admin_2fa_failed',
                targetType: 'auth',
                targetId: user.id,
                metadata: { reason: 'invalid_otp' },
                statusCode: 401
            });
            return res.status(401).json({ error: '2FA kodu gecersiz.' });
        }

        const token = createSessionToken(user, true);
        await adminAccess.clearFailedPasswords(req);
        await query('UPDATE users SET last_login = NOW() WHERE id = $1', [user.id]);
        await writeAdminAuditLog({
            req,
            adminUserId: user.id,
            action: 'admin_2fa_success',
            targetType: 'auth',
            targetId: user.id,
            statusCode: 200
        });

        delete user.admin_two_factor_secret;
        res.json({ token, user });
    } catch (err) {
        console.error('2FA verify error:', err);
        res.status(500).json({ error: '2FA dogrulamasi sirasinda bir hata olustu.' });
    }
});

// POST /api/register
router.post('/register', async (req, res) => {
    try {
        const { email, password, password_confirmation, name, school_key, department_idx } = req.body || {};
        if (!email || !password) return res.status(400).json({ error: 'E-posta ve \u015fifre gereklidir.' });
        if (typeof password !== 'string' || password.length < 6) return res.status(400).json({ error: 'Şifre en az 6 karakter olmalıdır.' });
        if (password_confirmation !== password) return res.status(400).json({ error: 'Şifreler eşleşmiyor. Aynı şifreyi tekrar girin.' });

        const regSetting = await query("SELECT value FROM settings WHERE key = 'registration_enabled'").catch(() => ({ rows: [] }));
        const isRegEnabled = String(regSetting.rows[0]?.value || 'true').toLowerCase() !== 'false';
        if (!isRegEnabled) {
            return res.status(403).json({ error: 'Yeni kullan\u0131c\u0131 kayd\u0131 ge\u00e7ici olarak kapat\u0131lm\u0131\u015ft\u0131r.' });
        }

        const checkUser = await query('SELECT id FROM users WHERE email = $1', [email]);
        if (checkUser.rows.length > 0) return res.status(400).json({ error: 'Bu e-posta adresiyle kay\u0131tl\u0131 bir hesap zaten var.' });

        // Split name into first/last
        const parts = (name || '').trim().split(' ');
        const first_name = parts[0] || 'Kullan\u0131c\u0131';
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
        res.status(500).json({ error: 'Kay\u0131t s\u0131ras\u0131nda bir hata olu\u015ftu' });
    }
});

// GET /api/data/schools - returns university->department->course hierarchy
router.get('/data/schools', async (req, res) => {
    try {
        const result = await query(`
            SELECT
                u.id AS university_id,
                u.name AS university_name,
                COALESCE(u.key, u.slug, u.name) AS university_key,
                d.id AS department_id,
                d.name AS department_name,
                c.id AS course_id,
                c.name AS course_name,
                c.year_number,
                c.semester,
                c.year_label,
                COUNT(DISTINCT e.id) AS exam_count,
                COALESCE(SUM(e.question_count),0) AS question_count
            FROM universities u
            LEFT JOIN departments d ON d.university_id = u.id
            LEFT JOIN courses c ON c.department_id = d.id
            LEFT JOIN exams e ON e.course_id = c.id
            WHERE u.is_active = true
            GROUP BY u.id, u.name, u.key, u.slug, d.id, d.name, c.id, c.name, c.year_number, c.semester, c.year_label
            ORDER BY u.name, d.name, c.year_number NULLS LAST, c.semester NULLS LAST, c.name
        `);

        const payload = {};
        for (const row of result.rows) {
            const schoolKey = buildSchoolKey(row.university_key || row.university_name || 'school');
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
        res.status(500).json({ error: 'Okul verileri y\u00fcklenemedi' });
    }
});

// GET /api/user - returns current user from token
router.get('/user', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });

        const decoded = jwt.verify(token, JWT_SECRET);
        const result = await query('SELECT id, email, first_name, last_name, role, university_id FROM users WHERE id = $1', [decoded.id]);
        if (result.rows.length === 0) return res.status(404).json({ error: 'Kullan\u0131c\u0131 bulunamad\u0131' });

        const user = result.rows[0];
        user.name = `${user.first_name} ${user.last_name}`.trim();
        res.json({ user });
    } catch (err) {
        res.status(401).json({ error: 'Ge\u00e7ersiz token' });
    }
});

// GET /api/data/exams - returns exams for user's department with question counts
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
                e.exam_year_label,
                e.exam_type,
                c.name AS course_name,
                c.year_number AS course_year_number,
                c.semester AS course_semester,
                c.year_label AS course_year_label,
                e.question_count
            FROM exams e
            JOIN courses c ON c.id = e.course_id
            JOIN departments d ON d.id = c.department_id
        `;
        const examOrder = `
            ORDER BY c.year_number NULLS LAST, c.semester NULLS LAST, c.name, e.exam_year_start DESC NULLS LAST, e.exam_year_label DESC NULLS LAST, e.exam_type
        `;

        if (deptId) {
            exams = await query(`${baseSelect} WHERE d.id = $1 ${examOrder}`, [deptId]);
        } else if (uniId) {
            exams = await query(`${baseSelect} WHERE d.university_id = $1 ${examOrder}`, [uniId]);
        } else {
            exams = await query(`${baseSelect} ${examOrder}`);
        }

        res.json(exams.rows.map(buildExamCompatRow));
    } catch (err) {
        console.error('Exams data error:', err);
        res.status(500).json({ error: 'S\u0131nav verileri y\u00fcklenemedi' });
    }
});

router.get('/favorites', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });

        const decoded = jwt.verify(token, JWT_SECRET);
        await ensureFavoritesTable();
        const favorites = await query(`
            SELECT item_type, item_key, item_label, created_at
            FROM user_favorites
            WHERE user_id = $1
            ORDER BY created_at DESC
        `, [decoded.id]).catch(() => ({ rows: [] }));

        res.json({ items: favorites.rows });
    } catch (err) {
        console.error('Favorites get error:', err);
        res.status(500).json({ error: 'Favoriler yuklenemedi' });
    }
});

router.post('/favorites/toggle', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });

        const decoded = jwt.verify(token, JWT_SECRET);
        await ensureFavoritesTable();
        const itemType = String(req.body?.item_type || '').trim().toLowerCase();
        const itemKey = String(req.body?.item_key || '').trim();
        const itemLabel = String(req.body?.item_label || '').trim();

        if (!['course', 'exam'].includes(itemType) || !itemKey) {
            return res.status(400).json({ error: 'Favori bilgisi gecersiz.' });
        }

        if (itemType === 'exam') {
            const examResult = await query('SELECT id FROM exams WHERE id = $1 LIMIT 1', [itemKey]);
            if (!examResult.rows.length) {
                return res.status(404).json({ error: 'Sinav bulunamadi.' });
            }
        }

        const existing = await query(`
            SELECT id
            FROM user_favorites
            WHERE user_id = $1 AND item_type = $2 AND item_key = $3
            LIMIT 1
        `, [decoded.id, itemType, itemKey]);

        if (existing.rows.length) {
            await query('DELETE FROM user_favorites WHERE id = $1', [existing.rows[0].id]);
            return res.json({ success: true, active: false });
        }

        await query(`
            INSERT INTO user_favorites (user_id, item_type, item_key, item_label)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (user_id, item_type, item_key) DO NOTHING
        `, [decoded.id, itemType, itemKey, itemLabel || itemKey]);

        res.json({ success: true, active: true });
    } catch (err) {
        console.error('Favorites toggle error:', err);
        res.status(500).json({ error: 'Favori kaydi guncellenemedi' });
    }
});

// GET /api/data/departments - returns departments for a university
router.get('/data/departments', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });

        const decoded = jwt.verify(token, JWT_SECRET);
        const userResult = await query('SELECT university_id FROM users WHERE id = $1', [decoded.id]);
        if (userResult.rows.length === 0) return res.status(404).json({ error: 'Kullan\u0131c\u0131 bulunamad\u0131' });

        const uniId = userResult.rows[0].university_id;
        if (!uniId) return res.json([]);

        const depts = await query('SELECT id, name FROM departments WHERE university_id = $1 ORDER BY name', [uniId]);
        res.json(depts.rows);
    } catch (err) {
        console.error('Departments error:', err);
        res.status(500).json({ error: 'B\u00f6l\u00fcm verileri y\u00fcklenemedi' });
    }
});

// GET /api/quiz/exam/:examId - returns questions for a specific exam
router.get('/quiz/exam/:examId', authMiddleware, async (req, res) => {
    try {
        const { examId } = req.params;
        if (!noteQuestionId.test(examId)) return res.status(400).json({ error: 'Geçersiz sınav.' });
        const { id: userId } = req.user;
        const premium = await hasPremiumStudyAccess(userId);
        const dailyQuiz = premium ? null : await dailyQuizStats(pool, userId);
        if (dailyQuiz?.remaining === 0) return res.status(402).json({ error: 'Günlük soru hakkınız doldu.', dailyQuiz });
        const requested = Math.max(1, Number.parseInt(req.query.limit, 10) || 60);
        const limit = Math.min(requested, dailyQuiz?.remaining ?? 60);
        const questions = await query(`
            SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e,
                   q.correct_option, q.admin_answer_corrected_at, q.source_content
            FROM questions q
            JOIN exams e ON e.id=q.exam_id AND e.is_active
            JOIN courses c ON c.id=e.course_id AND c.is_active
            JOIN departments d ON d.id=c.department_id AND d.is_active
            JOIN users u ON u.id=$2 AND (u.department_id=d.id OR
                (u.department_id IS NULL AND u.university_id=d.university_id) OR u.role='admin')
            WHERE e.id=$1
            ORDER BY q.question_no NULLS LAST, q.id LIMIT $3
        `, [examId, userId, limit]);

        const formatted = questions.rows.map(formatQuestionForClient).filter(Boolean);

        res.json(formatted);
    } catch (err) {
        console.error('Exam questions error:', err);
        res.status(500).json({ error: 'S\u0131nav sorular\u0131 y\u00fcklenemedi' });
    }
});

const campExamTypes = ['vize', 'final', 'butunleme'];

router.get('/quiz/camp/courses', authMiddleware, async (req, res) => {
    try {
        const { rows } = await query(`
            SELECT c.id, c.name, c.year_label, c.semester,
                   array_agg(DISTINCT e.exam_type ORDER BY e.exam_type) AS categories
            FROM users u
            JOIN courses c ON c.department_id = u.department_id AND c.is_active
            JOIN exams e ON e.course_id = c.id AND e.is_active
            WHERE u.id = $1 AND u.is_active AND e.exam_type = ANY($2::text[])
              AND e.question_count > 0
            GROUP BY c.id
            ORDER BY c.year_number, c.semester, c.name, c.id
        `, [req.user.id, campExamTypes]);
        res.set('Cache-Control', 'no-store').json(rows);
    } catch (err) {
        console.error('Question camp courses error:', err);
        res.status(500).json({ error: 'Soru Kampı dersleri yüklenemedi.' });
    }
});

router.post('/quiz/camp', authMiddleware, async (req, res) => {
    const { course_id, exam_type } = req.body || {};
    if (typeof course_id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(course_id)
        || !campExamTypes.includes(exam_type)) {
        return res.status(400).json({ error: 'Ders ve sınav türünü seçin.' });
    }
    try {
        const course = await query(`
            SELECT c.name FROM courses c JOIN users u ON u.department_id = c.department_id
            WHERE c.id = $1 AND c.is_active AND u.id = $2 AND u.is_active
        `, [course_id, req.user.id]);
        if (!course.rowCount) return res.status(404).json({ error: 'Ders bölümünüzde bulunamadı.' });

        const { rows } = await query(`
            SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e, q.correct_option, q.admin_answer_corrected_at,
                   COALESCE(NULLIF(e.source_url, ''), e.id::text) AS exam_key,
                   jsonb_strip_nulls(jsonb_build_object(
                       'choices', q.source_content->'choices', 'media', q.source_content->'media',
                       'html', q.source_content->'html', 'presentation', q.source_content->'presentation',
                       'quality_issues', q.source_content->'quality_issues',
                       'retained_from_previous_source', q.source_content->'retained_from_previous_source',
                       'source_page', q.source_content->'source_page'
                   )) AS source_content
            FROM exams e JOIN questions q ON q.exam_id = e.id
            WHERE e.course_id = $1 AND e.exam_type = $2 AND e.is_active AND q.correct_option IS NOT NULL
            ORDER BY e.exam_year_start DESC NULLS LAST, e.id, q.question_no, q.id
        `, [course_id, exam_type]);
        const camp = buildQuestionCamp(rows.map(row => ({
            question: { ...formatQuestionForClient(row), correct_idx: normalizeStoredQuestion(row).correctIdx }, examKey: row.exam_key
        })));
        if (!camp.questions.length) {
            return res.status(422).json({ error: `Bu ders ve sınav türünde ${camp.available} doğrulanmış farklı soru var. Kamp için en az 20 soru gerekiyor.` });
        }
        const questions = camp.questions.map(({ correct_idx, ...question }) => question);
        res.set('Cache-Control', 'no-store').json({ course_name: course.rows[0].name, questions });
    } catch (err) {
        console.error('Question camp error:', err);
        res.status(500).json({ error: 'Soru Kampı hazırlanamadı.' });
    }
});

router.get('/study/plan', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);
        const userId = decoded.id;

        const [
            dueReviewsResult,
            lastWrongsResult,
            weakCoursesResult,
            marksResult,
            streakResult,
            weeklyResult
        ] = await Promise.all([
            query(`
                SELECT COUNT(*)::int AS total
                FROM user_question_reviews
                WHERE user_id = $1
                  AND next_review_at <= NOW()
            `, [userId]).catch(() => ({ rows: [{ total: 0 }] })),
            query(`
                SELECT COUNT(*)::int AS total
                FROM (
                    SELECT DISTINCT ON (ua.question_id) ua.question_id, ua.is_correct, ua.answered_at
                    FROM user_answers ua
                    WHERE ua.user_id = $1
                      AND ua.answered_at >= NOW() - INTERVAL '7 days'
                    ORDER BY ua.question_id, ua.answered_at DESC, ua.id DESC
                ) latest
                WHERE latest.is_correct = false
            `, [userId]),
            query(`
                SELECT course_name,
                       COUNT(*)::int AS total,
                       SUM(CASE WHEN is_correct THEN 0 ELSE 1 END)::int AS wrong,
                       ROUND((SUM(CASE WHEN is_correct THEN 0 ELSE 1 END)::numeric / NULLIF(COUNT(*), 0)) * 100) AS wrong_rate
                FROM user_answers
                WHERE user_id = $1
                  AND course_name IS NOT NULL
                  AND course_name <> ''
                  AND answered_at >= NOW() - INTERVAL '30 days'
                GROUP BY course_name
                HAVING COUNT(*) >= 2 AND COUNT(*) FILTER (WHERE is_correct = false) > 0
                ORDER BY wrong_rate DESC NULLS LAST, total DESC
                LIMIT 6
            `, [userId]),
            query(`
                SELECT COUNT(*) FILTER (WHERE skipped_at IS NOT NULL)::int AS skipped,
                       (SELECT COUNT(*)::int FROM (
                           SELECT question_id FROM study_question_marks WHERE user_id = $1 AND note <> ''
                           UNION
                           SELECT question_id FROM (
                               SELECT DISTINCT ON (question_id) question_id, is_correct
                               FROM user_answers WHERE user_id = $1
                               ORDER BY question_id, answered_at DESC, id DESC
                           ) latest WHERE NOT is_correct
                       ) targeted) AS targeted
                FROM study_question_marks WHERE user_id = $1
            `, [userId]),
            query(`
                WITH answer_days AS (
                    SELECT DISTINCT DATE(answered_at) AS day
                    FROM user_answers
                    WHERE user_id = $1
                )
                SELECT COUNT(*)::int AS streak
                FROM answer_days
                WHERE day >= CURRENT_DATE - INTERVAL '30 days'
            `, [userId]),
            query(`
                SELECT COUNT(*)::int AS total
                FROM user_answers
                WHERE user_id = $1
                  AND answered_at >= DATE_TRUNC('week', NOW())
            `, [userId])
        ]);

        const dueReviews = dueReviewsResult.rows[0]?.total || 0;
        const recentMistakes = lastWrongsResult.rows[0]?.total || 0;
        const solvedThisWeek = weeklyResult.rows[0]?.total || 0;
        const weeklyGoal = 120;
        const weakCourses = weakCoursesResult.rows.map((row) => ({
            name: row.course_name,
            total: row.total,
            wrong: row.wrong,
            wrong_rate: Number(row.wrong_rate || 0)
        }));

        const marks = marksResult.rows[0];
        const quickActions = [
            {
                key: 'diagnostic',
                title: 'Karma Seviye Tespiti',
                description: 'Bölümündeki farklı derslerden sorular çöz. Sonuçta derslere göre güçlü ve geliştirilecek alanlarını gör.',
                cta: 'Karma Sınavı Başlat'
            },
            {
                key: 'weak_topics',
                title: 'Analize Göre Sınav',
                description: weakCourses.length ? `Son 30 gündeki sonuçlarına göre ${weakCourses.slice(0, 2).map(course => course.name).join(' ve ')} derslerinden hazırlanır.` : 'Bir karma sınav çözerek geliştirmen gereken dersleri belirle.',
                cta: 'Hedefli Sınavı Başlat',
                count: weakCourses.length,
                unit: 'ders'
            },
            {
                key: 'skipped',
                title: 'Boş Geçilen Sorular',
                description: 'Sınavda “Boş Geç” dediğin soruları yeniden çöz.',
                cta: 'Boş Sorulardan Sınav Başlat',
                count: marks.skipped,
                unit: 'soru'
            },
            {
                key: 'mistakes_notes',
                title: 'Yanlışlarım ve Notlarım',
                description: 'Son denemende yanlış cevapladığın ve not aldığın soruları tek sınavda tekrar et.',
                cta: 'Tekrar Sınavı Başlat',
                count: marks.targeted,
                unit: 'soru'
            }
        ];

        res.json({
            headline: dueReviews > 0
                ? 'Bugün tekrar edilmesi gereken soruların var.'
                : recentMistakes > 0
                    ? 'Son yanlışlarını kapatmak için kısa bir tekrar iyi olur.'
                    : 'Bugün yeni bir setle ritmini koru.',
            due_reviews: dueReviews,
            recent_mistakes: recentMistakes,
            solved_this_week: solvedThisWeek,
            weekly_goal: weeklyGoal,
            streak_days: streakResult.rows[0]?.streak || 0,
            weak_courses: weakCourses,
            quick_actions: quickActions,
            recommendations: [
                weakCourses[0] ? `${weakCourses[0].name} dersinde hata oranın yüksek.` : null,
                dueReviews > 0 ? `${dueReviews} soru tekrar zamanına girdi.` : null,
                solvedThisWeek < weeklyGoal ? `Haftalık hedefe ulaşmak için ${weeklyGoal - solvedThisWeek} soru daha çözülmeli.` : 'Haftalık hedef tamamlandı.'
            ].filter(Boolean)
        });
    } catch (err) {
        console.error('Study plan error:', err);
        res.status(500).json({ error: 'Çalışma planı oluşturulamadı.' });
    }
});

router.get('/quiz/review-queue', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);
        const userId = decoded.id;
        const scenario = String(req.query.scenario || 'quick_review').trim();
        const limit = Math.min(40, Math.max(5, Number.parseInt(req.query.limit, 10) || 10));

        let rows = [];

        if (scenario === 'diagnostic') {
            const result = await query(`
                WITH selected_courses AS (
                    SELECT c.id, c.name
                    FROM users u JOIN courses c ON c.department_id = u.department_id
                    WHERE u.id = $1 AND c.is_active
                      AND EXISTS (SELECT 1 FROM exams e WHERE e.course_id = c.id AND e.is_active AND e.question_count > 0)
                    ORDER BY RANDOM() LIMIT 6
                )
                SELECT picked.*, c.name AS course_name
                FROM selected_courses c CROSS JOIN LATERAL (
                    SELECT candidate.*, row_number() OVER () AS sample_order FROM (
                        SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e, q.correct_option, q.admin_answer_corrected_at, q.source_content
                        FROM exams e JOIN questions q ON q.exam_id = e.id
                        WHERE e.course_id = c.id AND e.is_active AND q.correct_option IS NOT NULL
                        ORDER BY RANDOM() LIMIT 8
                    ) candidate
                ) picked
                ORDER BY picked.sample_order, c.id
            `, [userId]);
            rows = result.rows;
        } else if (scenario === 'skipped' || scenario === 'mistakes_notes') {
            const result = await query(`
                WITH latest AS (
                    SELECT DISTINCT ON (question_id) question_id, is_correct, answered_at
                    FROM user_answers WHERE user_id = $1
                    ORDER BY question_id, answered_at DESC, id DESC
                ), targets AS (
                    SELECT question_id, skipped_at AS activity_at
                    FROM study_question_marks WHERE user_id = $1 AND $3 = 'skipped' AND skipped_at IS NOT NULL
                    UNION ALL
                    SELECT question_id, updated_at FROM study_question_marks
                    WHERE user_id = $1 AND $3 = 'mistakes_notes' AND note <> ''
                    UNION ALL
                    SELECT question_id, answered_at FROM latest WHERE $3 = 'mistakes_notes' AND NOT is_correct
                )
                SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e,
                       q.correct_option, q.admin_answer_corrected_at, q.source_content, c.name AS course_name
                FROM (SELECT question_id, MAX(activity_at) AS activity_at FROM targets GROUP BY question_id) t
                JOIN questions q ON q.id = t.question_id JOIN exams e ON e.id = q.exam_id JOIN courses c ON c.id = e.course_id
                WHERE e.is_active AND c.is_active
                ORDER BY t.activity_at DESC, q.id LIMIT $2
            `, [userId, limit, scenario]);
            rows = result.rows;
        } else if (scenario === 'mistakes_7d') {
            const result = await query(`
                SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e, q.correct_option, q.admin_answer_corrected_at, q.source_content
                FROM (
                    SELECT DISTINCT ON (ua.question_id) ua.question_id, ua.is_correct, ua.answered_at
                    FROM user_answers ua
                    WHERE ua.user_id = $1
                      AND ua.answered_at >= NOW() - INTERVAL '7 days'
                    ORDER BY ua.question_id, ua.answered_at DESC, ua.id DESC
                ) latest
                JOIN questions q ON q.id = latest.question_id
                WHERE latest.is_correct = false
                ORDER BY latest.answered_at DESC
                LIMIT $2
            `, [userId, limit]);
            rows = result.rows;
        } else if (scenario === 'weak_topics') {
            const requestedCourses = Array.isArray(req.query.course)
                ? req.query.course.filter(name => typeof name === 'string' && name.length <= 255).slice(0, 6)
                : typeof req.query.course === 'string' && req.query.course.length <= 255 ? [req.query.course] : [];
            let names = requestedCourses;
            if (!names.length) {
                const weakCourses = await query(`
                SELECT course_name
                FROM user_answers
                WHERE user_id = $1
                  AND course_name IS NOT NULL
                  AND course_name <> ''
                  AND answered_at >= NOW() - INTERVAL '30 days'
                GROUP BY course_name
                HAVING COUNT(*) >= 2 AND COUNT(*) FILTER (WHERE is_correct = false) > 0
                ORDER BY (SUM(CASE WHEN is_correct THEN 0 ELSE 1 END)::numeric / NULLIF(COUNT(*), 0)) DESC NULLS LAST, COUNT(*) DESC
                LIMIT 2
                `, [userId]);
                names = weakCourses.rows.map(row => row.course_name);
            }
            if (names.length > 0) {
                const result = await query(`
                    SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e, q.correct_option, q.admin_answer_corrected_at, q.source_content, c.name AS course_name
                    FROM users u JOIN courses c ON c.department_id = u.department_id
                    JOIN exams e ON e.course_id = c.id
                    JOIN questions q ON q.exam_id = e.id
                    WHERE u.id = $3 AND c.name = ANY($1) AND c.is_active AND e.is_active AND q.correct_option IS NOT NULL
                    ORDER BY RANDOM()
                    LIMIT $2
                `, [names, limit * 2, userId]);
                rows = result.rows;
            }
        } else {
            const result = await query(`
                SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e, q.correct_option, q.admin_answer_corrected_at, q.source_content
                FROM user_question_reviews r
                JOIN questions q ON q.id = r.question_id
                WHERE r.user_id = $1
                  AND r.next_review_at <= NOW()
                ORDER BY r.next_review_at ASC, r.updated_at DESC
                LIMIT $2
            `, [userId, limit]).catch(() => ({ rows: [] }));
            rows = result.rows;

            if (rows.length === 0 && scenario !== 'quick_review') {
                const fallback = await query(`
                    SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e, q.correct_option, q.admin_answer_corrected_at, q.source_content
                    FROM (
                        SELECT DISTINCT ON (ua.question_id) ua.question_id, ua.is_correct, ua.answered_at
                        FROM user_answers ua
                        WHERE ua.user_id = $1
                        ORDER BY ua.question_id, ua.answered_at DESC, ua.id DESC
                    ) latest
                    JOIN questions q ON q.id = latest.question_id
                    WHERE latest.is_correct = false
                    ORDER BY latest.answered_at DESC
                    LIMIT $2
                `, [userId, limit]);
                rows = fallback.rows;
            }
        }

        const formatted = rows.map(row => ({ ...formatQuestionForClient(row), course_name: row.course_name }));
        res.set('Cache-Control', 'no-store');
        if (scenario === 'diagnostic' || scenario === 'weak_topics') {
            return res.json(formatted.filter(question => question.answer_known).slice(0, limit));
        }
        res.json(formatted);
    } catch (err) {
        console.error('Review queue error:', err);
        res.status(500).json({ error: 'Tekrar kuyruğu alınamadı.' });
    }
});

router.get('/quiz/frequency/:id', authMiddleware, async (req, res) => {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(req.params.id)) {
        return res.status(400).json({ error: 'Gecersiz soru.' });
    }
    try {
        const { rows } = await query(`
            WITH original AS (
                SELECT e.course_id, q.question_text, q.source_content
                FROM questions q JOIN exams e ON e.id = q.exam_id WHERE q.id = $1
            )
            SELECT COUNT(DISTINCT e.id)::int AS appearances,
                   array_agg(DISTINCT e.exam_year_start ORDER BY e.exam_year_start) AS years
            FROM original o
            JOIN exams e ON e.course_id = o.course_id AND e.is_active
            JOIN questions q ON q.exam_id = e.id
            WHERE e.exam_year_start BETWEEN (EXTRACT(YEAR FROM CURRENT_DATE)::int - 5)
                                        AND EXTRACT(YEAR FROM CURRENT_DATE)::int
              AND length(trim(o.question_text)) >= 20
              AND lower(trim(regexp_replace(q.question_text, '[[:space:]]+', ' ', 'g')))
                = lower(trim(regexp_replace(o.question_text, '[[:space:]]+', ' ', 'g')))
              AND COALESCE(q.source_content::text, '') NOT LIKE '%"media"%'
              AND COALESCE(o.source_content::text, '') NOT LIKE '%"media"%'
        `, [req.params.id]);
        res.json({ appearances: rows[0]?.appearances || 0, years: rows[0]?.years || [] });
    } catch (err) {
        console.error('Question frequency error:', err);
        res.status(500).json({ error: 'Cikma sikligi hesaplanamadi.' });
    }
});

const noteQuestionId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

router.get('/quiz/notes', authMiddleware, async (req, res) => {
    try {
        const term = String(req.query.q || '').trim().slice(0, 100);
        const page = Math.max(1, Math.min(10000, parseInt(req.query.page, 10) || 1));
        const premium = await hasPremiumStudyAccess(req.user.id);
        const { rows } = await query(`
            WITH ranked AS (
                SELECT m.*, row_number() OVER (ORDER BY COALESCE(m.note_created_at, m.updated_at), m.question_id) AS position
                FROM study_question_marks m WHERE m.user_id = $1 AND m.note <> ''
            )
            SELECT m.question_id, m.updated_at, c.name AS course,
                   NOT ($4 OR m.position <= 5) AS locked,
                   CASE WHEN $4 OR m.position <= 5 THEN m.note END AS note,
                   CASE WHEN $4 OR m.position <= 5 THEN q.question_text END AS question_text
            FROM ranked m JOIN questions q ON q.id = m.question_id
            LEFT JOIN exams e ON e.id = q.exam_id LEFT JOIN courses c ON c.id = e.course_id
            WHERE $2 = '' OR strpos(lower(c.name), lower($2)) > 0
                  OR (($4 OR m.position <= 5) AND (strpos(lower(m.note), lower($2)) > 0
                      OR strpos(lower(q.question_text), lower($2)) > 0))
            ORDER BY m.position
            LIMIT 21 OFFSET $3
        `, [req.user.id, term, (page - 1) * 20, premium]);
        res.set('Cache-Control', 'no-store').json({ notes: rows.slice(0, 20), has_more: rows.length > 20, premium });
    } catch (err) {
        console.error('Notebook error:', err);
        res.status(500).json({ error: 'Notlar yüklenemedi.' });
    }
});

router.delete('/quiz/notes/:id', authMiddleware, async (req, res) => {
    if (!noteQuestionId.test(req.params.id)) return res.status(400).json({ error: 'Geçersiz soru.' });
    try {
        await query("UPDATE study_question_marks SET note = '', note_created_at = NULL, updated_at = NOW() WHERE user_id=$1 AND question_id=$2 AND note <> ''",
            [req.user.id, req.params.id]);
        res.json({ success: true });
    } catch {
        res.status(500).json({ error: 'Not silinemedi.' });
    }
});

router.get('/quiz/notes/:id/question', authMiddleware, async (req, res) => {
    if (!noteQuestionId.test(req.params.id)) return res.status(400).json({ error: 'Geçersiz soru.' });
    try {
        if (!await hasPremiumStudyAccess(req.user.id)) {
            return res.status(402).json({ error: 'Soruya geçmek için Premium gerekli.' });
        }
        const { rows: [question] } = await query(`
            SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e,
                   q.correct_option, q.admin_answer_corrected_at, q.source_content
            FROM study_question_marks m JOIN questions q ON q.id=m.question_id
            WHERE m.user_id=$1 AND m.question_id=$2 AND m.note <> ''
        `, [req.user.id, req.params.id]);
        if (!question) return res.status(404).json({ error: 'Notlu soru bulunamadı.' });
        res.set('Cache-Control', 'no-store').json(formatQuestionForClient(question));
    } catch {
        res.status(500).json({ error: 'Soru yüklenemedi.' });
    }
});

router.get('/quiz/study-mark/:id', authMiddleware, async (req, res) => {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(req.params.id)) {
        return res.status(400).json({ error: 'Geçersiz soru.' });
    }
    try {
        const premium = await hasPremiumStudyAccess(req.user.id);
        const { rows } = await query(`
            SELECT note FROM study_question_marks m WHERE m.user_id=$1 AND m.question_id=$2
              AND ($3 OR m.note = '' OR m.question_id IN (
                  SELECT question_id FROM study_question_marks WHERE user_id=$1 AND note <> ''
                  ORDER BY COALESCE(note_created_at, updated_at), question_id LIMIT 5
              ))
        `, [req.user.id, req.params.id, premium]);
        res.set('Cache-Control', 'no-store').json({ note: rows[0]?.note || '' });
    } catch (error) {
        res.status(500).json({ error: 'Not yüklenemedi.' });
    }
});

router.post('/quiz/study-mark', authMiddleware, async (req, res) => {
    const { question_id, note, skipped } = req.body || {};
    const hasNote = typeof note === 'string' && note.length <= 1000;
    if (typeof question_id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(question_id)
        || (skipped !== true && !hasNote) || (note !== undefined && !hasNote)) {
        return res.status(400).json({ error: 'Soru ve not bilgilerini kontrol edin.' });
    }
    try {
        const premium = hasNote && note.trim() ? await hasPremiumStudyAccess(req.user.id) : false;
        const saved = await query(`
            INSERT INTO study_question_marks (user_id, question_id, skipped_at, note, note_created_at)
            SELECT $1, id, CASE WHEN $3 THEN NOW() END, COALESCE($4, ''), CASE WHEN $4 <> '' THEN NOW() END
            FROM questions WHERE id = $2
            ON CONFLICT (user_id, question_id) DO UPDATE SET
                skipped_at = CASE WHEN $3 THEN NOW() ELSE study_question_marks.skipped_at END,
                note = COALESCE($4, study_question_marks.note),
                note_created_at = CASE WHEN $4 = '' THEN NULL
                                       WHEN $4 IS NOT NULL THEN COALESCE(study_question_marks.note_created_at, CASE WHEN study_question_marks.note <> '' THEN study_question_marks.updated_at ELSE NOW() END)
                                       ELSE COALESCE(study_question_marks.note_created_at,
                                           CASE WHEN study_question_marks.note <> '' THEN study_question_marks.updated_at END) END,
                updated_at = NOW()
            WHERE $5 OR COALESCE($4, '') = '' OR study_question_marks.note = ''
            RETURNING note
        `, [req.user.id, question_id, skipped === true, hasNote ? note.trim() : null, premium]);
        if (!saved.rowCount) {
            const exists = await query('SELECT 1 FROM questions WHERE id=$1', [question_id]);
            if (!exists.rowCount) return res.status(404).json({ error: 'Soru bulunamadı.' });
            return res.status(402).json({ error: 'Not düzenlemek için Premium gerekli.' });
        }
        res.json({ note: saved.rows[0].note });
    } catch (error) {
        res.status(500).json({ error: 'Soru kaydı güncellenemedi.' });
    }
});

router.post('/quiz/review-state', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);
        const userId = decoded.id;
        const questionId = String(req.body?.question_id || '').trim();
        const state = String(req.body?.state || '').trim();

        if (!questionId) return res.status(400).json({ error: 'question_id gerekli.' });

        const current = await query(`
            SELECT repetition_count
            FROM user_question_reviews
            WHERE user_id = $1 AND question_id = $2
            LIMIT 1
        `, [userId, questionId]).catch(() => ({ rows: [] }));

        const repetitionCount = Math.max(0, Number(current.rows[0]?.repetition_count || 0) + 1);
        const nextInDays = resolveReviewSchedule(state, repetitionCount);

        await query(`
            INSERT INTO user_question_reviews (
                user_id, question_id, mastery_state, repetition_count, next_review_at, last_result_at, updated_at
            )
            VALUES ($1, $2, $3, $4, NOW() + ($5 * INTERVAL '1 day'), NOW(), NOW())
            ON CONFLICT (user_id, question_id)
            DO UPDATE SET
                mastery_state = EXCLUDED.mastery_state,
                repetition_count = EXCLUDED.repetition_count,
                next_review_at = EXCLUDED.next_review_at,
                last_result_at = NOW(),
                updated_at = NOW()
        `, [userId, questionId, state, repetitionCount, nextInDays]).catch(async () => {
            await query(`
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
                )
            `);
            await query(`
                INSERT INTO user_question_reviews (
                    user_id, question_id, mastery_state, repetition_count, next_review_at, last_result_at, updated_at
                )
                VALUES ($1, $2, $3, $4, NOW() + ($5 * INTERVAL '1 day'), NOW(), NOW())
                ON CONFLICT (user_id, question_id)
                DO UPDATE SET
                    mastery_state = EXCLUDED.mastery_state,
                    repetition_count = EXCLUDED.repetition_count,
                    next_review_at = EXCLUDED.next_review_at,
                    last_result_at = NOW(),
                    updated_at = NOW()
            `, [userId, questionId, state, repetitionCount, nextInDays]);
        });

        res.json({ success: true, next_review_in_days: nextInDays });
    } catch (err) {
        console.error('Review state error:', err);
        res.status(500).json({ error: 'Tekrar durumu kaydedilemedi.' });
    }
});

router.post('/quiz/session-summary', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        jwt.verify(token, JWT_SECRET);

        const total = Math.max(0, Number(req.body?.total || 0));
        const correct = Math.max(0, Number(req.body?.correct || 0));
        const wrong = Math.max(0, Number(req.body?.wrong || 0));
        const avgTimeSpent = Math.max(0, Number(req.body?.avg_time_spent || 0));
        const longestWrongStreak = Math.max(0, Number(req.body?.longest_wrong_streak || 0));
        const easyMistakes = Math.max(0, Number(req.body?.easy_mistakes || 0));
        const lastSegmentAccuracy = Math.max(0, Number(req.body?.last_segment_accuracy || 0));
        const overallAccuracy = total > 0 ? Math.round((correct / total) * 100) : 0;

        const commentary = buildStudyCommentary({
            avg_time_spent: avgTimeSpent,
            longest_wrong_streak: longestWrongStreak,
            easy_mistakes: easyMistakes,
            last_segment_accuracy: lastSegmentAccuracy,
            overall_accuracy: overallAccuracy
        });

        res.json({
            success: true,
            commentary,
            overall_accuracy: overallAccuracy,
            total,
            correct,
            wrong
        });
    } catch (err) {
        console.error('Session summary error:', err);
        res.status(500).json({ error: 'Oturum analizi olusturulamadi.' });
    }
});
// GET /api/me - returns current user profile + subscription info
router.get('/me', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);
        const result = await query(`
            SELECT u.id, u.email, u.first_name, u.last_name, u.role, u.university_id, u.department_id, u.created_at,
                   uni.name as university_name, uni.key as university_key, uni.slug as university_slug, dep.name as department_name
            FROM users u
            LEFT JOIN universities uni ON uni.id = u.university_id
            LEFT JOIN departments dep ON dep.id = u.department_id
            WHERE u.id = $1
        `, [decoded.id]);
        if (result.rows.length === 0) return res.status(404).json({ error: 'Kullan\u0131c\u0131 bulunamad\u0131' });
        const user = result.rows[0];
        user.name = `${user.first_name} ${user.last_name}`.trim();
        user.school_key = user.university_key
            ? buildSchoolKey(user.university_key)
            : user.university_slug
                ? buildSchoolKey(user.university_slug)
                : (user.university_name ? buildSchoolKey(user.university_name) : null);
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
            SELECT s.id, s.provider, COALESCE(m.paid_since, s.start_date) AS start_date, COALESCE(m.paid_until, s.end_date) AS end_date, ${accessEnd} AS access_end_date,
                   s.auto_renew, s.cancelled_at, s.customer_portal_url, s.update_payment_method_url
            FROM subscriptions s
            LEFT JOIN iyzico_memberships m ON s.provider = 'iyzico' AND m.mode = 'live'
                AND m.user_id = s.user_id AND m.reference_code::text = s.provider_subscription_id
            WHERE s.user_id = $1
              AND (${accessEnd}) > NOW()
              AND COALESCE(LOWER(s.status), 'active') NOT IN ('expired', 'cancelled')
            ORDER BY s.end_date DESC
            LIMIT 1
        `, [user.id]);
        const activeSub = subCheck.rows[0] || await getSandboxPremium(user.id);
        const hasActiveSubscription = Boolean(activeSub);
        const recurring = await query(`
            SELECT m.paid_until FROM iyzico_memberships m JOIN users u ON u.id = m.user_id
            WHERE m.user_id = $1 AND m.reference_code IS NOT NULL AND m.closed_at IS NULL
              AND (m.mode = 'live' OR ($2 = 'sandbox' AND m.mode = 'sandbox' AND u.role = 'admin' AND u.is_active))
        `, [user.id, getIyzicoConfig()?.mode || null]);

        // Subscription details for frontend
        let subscription_started_at = null;
        let subscription_end_date = null;
        let subscription_cancelled = false;
        let subscription_days_remaining = 0;
        let subscription_provider = null;
        let subscription_manage_url = null;
        let subscription_update_payment_url = null;
        if (activeSub) {
            subscription_started_at = activeSub.start_date;
            subscription_end_date = activeSub.end_date;
            subscription_cancelled = activeSub.cancelled_at != null || activeSub.auto_renew === false;
            subscription_provider = activeSub.provider || null;
            subscription_manage_url = activeSub.customer_portal_url || null;
            subscription_update_payment_url = activeSub.update_payment_method_url || null;
            const endDate = new Date(activeSub.end_date);
            const now = new Date();
            subscription_days_remaining = Math.max(0, Math.ceil((endDate - now) / (1000 * 60 * 60 * 24)));
        }

        const oneTimeProvider = ['iyzico_oneoff','iyzico_sandbox_oneoff'].includes(subscription_provider);
        const oneTimeHistory = oneTimeProvider || (!hasActiveSubscription && (await query("SELECT 1 FROM subscriptions WHERE user_id=$1 AND provider='iyzico_oneoff' LIMIT 1",[user.id])).rowCount>0);
        const dailyQuiz = await dailyQuizStats(pool, user.id);

        res.json({ user, hasActiveSubscription, subscription_auto_renews: recurring.rowCount > 0, dailyQuiz, subscription_started_at, subscription_end_date, subscription_cancelled, subscription_days_remaining, subscription_access_end_date: activeSub?.access_end_date || subscription_end_date, subscription_one_time_renewal: oneTimeHistory, subscription_can_renew_now: (oneTimeProvider && Date.parse(subscription_end_date)-Date.now() <= 72*60*60*1000) || (subscription_provider === 'iyzico' && subscription_days_remaining <= 3) || (!hasActiveSubscription && recurring.rows.some(row => row.paid_until && new Date(row.paid_until) <= new Date())), subscription_provider, subscription_manage_url, subscription_update_payment_url });
    } catch (err) {
        console.error('Me error:', err);
        res.status(401).json({ error: 'Ge\u00e7ersiz token' });
    }
});

// POST /api/subscription/cancel - soft cancel (keeps active until expiry)
// POST /api/subscription/cancel â€” subscription management entrypoint
router.post('/subscription/cancel', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);

        const mode = getIyzicoConfig()?.mode;
        const { rows: [membership] } = await query(`
            SELECT m.reference_code, m.mode FROM iyzico_memberships m JOIN users u ON u.id = m.user_id
            WHERE m.user_id = $1 AND u.is_active AND m.reference_code IS NOT NULL
              AND (m.closed_at IS NULL OR m.paid_until > NOW())
              AND (m.mode = 'live' OR ($2 = 'sandbox' AND m.mode = 'sandbox' AND u.role = 'admin'))
            ORDER BY (m.closed_at IS NULL) DESC, (m.mode = 'live') DESC, m.paid_until DESC NULLS LAST
            LIMIT 1
        `, [decoded.id, mode || null]);
        if (membership) {
            const {cancelMembership} = require('./payment');
            if (membership.mode !== mode) return res.status(503).json({error:'iyzico yenilemesi şu anda durdurulamıyor.'});
            if (!await cancelMembership(decoded.id, membership.reference_code, membership.mode)) {
                return res.status(404).json({error:'iyzico aboneliği bulunamadı.'});
            }
            return res.json({success:true,message:'Otomatik yenileme durduruldu. Premium erişiminizin bitiş tarihini profilinizde görebilirsiniz.'});
        }

        const subResult = await query(`
            SELECT id, provider, auto_renew
            FROM subscriptions
            WHERE user_id = $1
              AND end_date > NOW()
              AND COALESCE(LOWER(status), 'active') NOT IN ('expired', 'cancelled')
            ORDER BY end_date DESC
            LIMIT 1
        `, [decoded.id]);
        if (subResult.rows.length === 0) {
            return res.status(404).json({ error: 'Aktif abonelik bulunamadi.' });
        }

        const activeSub = subResult.rows[0];
        if (activeSub.provider && activeSub.auto_renew !== false) {
            return res.status(409).json({ error: 'Otomatik yenilemeyi durdurmak için destek ile iletişime geçin.' });
        }

        await query(`UPDATE subscriptions SET auto_renew = false, cancelled_at = COALESCE(cancelled_at, NOW()) WHERE id = $1`, [activeSub.id]);
        res.json({ success: true, message: 'Abonelik iptal edildi. Eri\u015fiminiz s\u00fcre sonuna kadar devam edecek, sonras\u0131nda yenileme yap\u0131lmayacak ve tekrar \u00fccret al\u0131nmayacak.' });
    } catch (err) {
        console.error('Cancel subscription error:', err);
        res.status(500).json({ error: 'Abonelik iptal edilemedi.' });
    }
});


// GET /api/data/settings - returns monthly price and trial settings
router.get('/data/settings', async (req, res) => {
    try {
        const result = await query("SELECT key, value FROM settings WHERE key IN ('monthly_price', 'trial_seconds', 'site_name', 'maintenance_mode', 'registration_enabled', 'max_daily_questions', 'site_logo_url', 'site_favicon_url')").catch(() => ({ rows: [] }));
        const settings = {};
        result.rows.forEach(r => { settings[r.key] = r.value; });
        res.json({
            monthly_price: settings.monthly_price || '49.99',
            trial_seconds: parseInt(settings.trial_seconds || 600),
            site_name: settings.site_name || 'Acik ve Uzaktan Akademi',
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
            site_name: 'Acik ve Uzaktan Akademi',
            maintenance_mode: 'false',
            registration_enabled: 'true',
            max_daily_questions: '100',
            site_logo_url: '',
            site_favicon_url: ''
        });
    }
});

// POST /api/quiz/answer - answer a question
router.post('/quiz/answer', async (req, res) => {
    let db;
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);
        const { question_id, selected_idx, time_spent_seconds = 0 } = req.body;

        // Get question
        const qResult = await query(`
            SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e,
                   q.correct_option, q.admin_answer_corrected_at, q.source_content
            FROM questions q JOIN exams e ON e.id=q.exam_id AND e.is_active
            JOIN courses c ON c.id=e.course_id AND c.is_active
            JOIN departments d ON d.id=c.department_id AND d.is_active
            JOIN users u ON u.id=$2 AND (u.department_id=d.id OR
                (u.department_id IS NULL AND u.university_id=d.university_id) OR u.role='admin')
            WHERE q.id=$1
        `, [question_id, decoded.id]);
        if (qResult.rows.length === 0) return res.status(404).json({ error: 'Soru bulunamadi' });
        const q = qResult.rows[0];
        const normalized = normalizeStoredQuestion(q);
        if (normalized.options.length < 2 || normalized.correctIdx < 0) {
            return res.json({scored:false,correct:null,correct_idx:null,explanation:'Kaynak cevabı güncel olarak doğrulanamadı; bu soru puanlamaya katılmadı.'});
        }
        if (!Number.isInteger(selected_idx) || selected_idx<0 || selected_idx>=normalized.options.length) return res.status(400).json({error:'Geçersiz seçenek.'});
        const correctLetter = normalized.correctLetter;
        const correctIdx = normalized.correctIdx;
        const isCorrect = selected_idx === correctIdx;

        // Get course name for the question
        const courseResult = await query(`
            SELECT c.name FROM courses c JOIN exams e ON e.course_id = c.id JOIN questions q ON q.exam_id = e.id WHERE q.id = $1
        `, [question_id]);
        const courseName = courseResult.rows[0]?.name || '';

        db = await pool.connect();
        await db.query('BEGIN');
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 905))', [decoded.id]);
        const active = await db.query(`
            SELECT 1 FROM subscriptions s WHERE s.user_id=$1 AND (${accessEnd})>NOW()
              AND COALESCE(lower(status),'active') NOT IN ('expired','cancelled') LIMIT 1
        `, [decoded.id]);
        const unlimited = Boolean(active.rowCount || await getSandboxPremium(decoded.id));
        const before = await dailyQuizStats(db, decoded.id);
        if (!unlimited && before.remaining === 0) {
            await db.query('ROLLBACK');
            return res.status(402).json({ error: 'Bugunku soru hakkin doldu.', dailyQuiz: before });
        }
        // Grade history and review scheduling are saved together.
        await db.query(`
            WITH saved AS (
                INSERT INTO user_answers (user_id, question_id, selected_idx, correct_idx, is_correct, course_name)
                VALUES ($1, $2, $3, $4, $5, $6)
                RETURNING user_id, question_id
            ), cleared_skip AS (
                UPDATE study_question_marks m SET skipped_at = NULL
                FROM saved WHERE m.user_id = saved.user_id AND m.question_id = saved.question_id AND m.skipped_at IS NOT NULL
            ), initial_review AS (
                INSERT INTO user_question_reviews (user_id, question_id, mastery_state, repetition_count, next_review_at)
                SELECT user_id, question_id, 'auto', 0, NOW() + INTERVAL '1 day' FROM saved WHERE NOT $5
                ON CONFLICT (user_id, question_id) DO UPDATE SET
                    mastery_state = 'auto', repetition_count = 0,
                    next_review_at = NOW() + INTERVAL '1 day', last_result_at = NOW(), updated_at = NOW()
            )
            UPDATE user_question_reviews r SET
                repetition_count = r.repetition_count + 1,
                next_review_at = CASE r.repetition_count
                    WHEN 0 THEN NOW() + INTERVAL '3 days'
                    WHEN 1 THEN NOW() + INTERVAL '7 days'
                    ELSE NULL END,
                last_result_at = NOW(), updated_at = NOW()
            FROM saved WHERE $5 AND r.user_id = saved.user_id AND r.question_id = saved.question_id
                AND r.mastery_state = 'auto' AND r.next_review_at <= NOW()
        `, [decoded.id, question_id, selected_idx, correctIdx, isCorrect, courseName]);

        await db.query(`
            INSERT INTO user_question_attempts (user_id, question_id, selected_option, is_correct, time_spent_seconds)
            VALUES ($1, $2, $3, $4, $5)
        `, [decoded.id, question_id, String(selected_idx), isCorrect, Math.max(0, Number(time_spent_seconds) || 0)]);

        const dailyQuiz = await dailyQuizStats(db, decoded.id);
        await db.query('COMMIT');
        res.json({
            dailyQuiz,
            correct: isCorrect,
            correct_idx: correctIdx,
            explanation: q.explanation || (isCorrect ? '' : `Dogru cevap: ${correctLetter}`)
        });
    } catch (err) {
        if (db) await db.query('ROLLBACK').catch(() => {});
        console.error('Answer error:', err);
        res.status(500).json({ error: 'Cevap kaydedilemedi' });
    } finally {
        if (db) db.release();
    }
});

async function hasPremiumStudyAccess(userId) {
    const active = await query(`
        SELECT 1 FROM subscriptions s
        WHERE s.user_id = $1 AND (${accessEnd}) > NOW()
          AND COALESCE(LOWER(status), 'active') NOT IN ('expired', 'cancelled')
        LIMIT 1
    `, [userId]);
    return Boolean(active.rowCount || await getSandboxPremium(userId));
}

// GET /api/quiz/mistakes - wrong answers
router.get('/quiz/mistakes', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);

        const result = await query(`
            SELECT latest.question_id, latest.selected_idx, latest.correct_idx, latest.course_name, latest.answered_at,
                   q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e
            FROM (
                SELECT DISTINCT ON (ua.question_id)
                       ua.question_id, ua.selected_idx, ua.correct_idx, ua.course_name, ua.answered_at, ua.is_correct
                FROM user_answers ua
                WHERE ua.user_id = $1
                ORDER BY ua.question_id, ua.answered_at DESC, ua.id DESC
            ) latest
            JOIN questions q ON q.id = latest.question_id
            WHERE latest.is_correct = false
            ORDER BY latest.answered_at DESC
            LIMIT 50
        `, [decoded.id]);

        const premium = await hasPremiumStudyAccess(decoded.id);
        const mistakes = result.rows.map(m => {
            if (!premium) {
                return {
                    preview: true,
                    course_name: m.course_name,
                    answered_at: m.answered_at,
                    question_text: String(m.question_text || '').replace(/[^\s]/gu, '•').slice(0, 180)
                };
            }
            const normalized = normalizeQuestionOptions(m);
            return {
                question_id: m.question_id,
                question_text: m.question_text,
                options: normalized.options,
                selected_idx: m.selected_idx,
                correct_idx: m.correct_idx,
                course_name: m.course_name,
                answered_at: m.answered_at
            };
        }).filter(m => m.preview || m.options.length >= 2);
        res.json(mistakes);
    } catch (err) {
        console.error('Mistakes error:', err);
        res.json([]);
    }
});

// GET /api/quiz/mistakes/review - get wrong answers as quiz questions
router.get('/quiz/mistakes/review', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);
        if (!await hasPremiumStudyAccess(decoded.id)) {
            return res.status(402).json({ error: 'Hataları tekrar etmek için Premium gerekli.' });
        }
        const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));

        const result = await query(`
            SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e, q.correct_option, q.admin_answer_corrected_at, q.source_content
            FROM (
                SELECT DISTINCT ON (ua.question_id)
                       ua.question_id, ua.is_correct, ua.answered_at, ua.id
                FROM user_answers ua
                WHERE ua.user_id = $1
                ORDER BY ua.question_id, ua.answered_at DESC, ua.id DESC
            ) latest
            JOIN questions q ON q.id = latest.question_id
            WHERE latest.is_correct = false
            ORDER BY latest.answered_at DESC, q.id
            LIMIT $2
        `, [decoded.id, limit]);

        const formatted = result.rows.map(formatQuestionForClient).filter(Boolean);
        res.json(formatted);
    } catch (err) {
        console.error('Mistakes review error:', err);
        res.json([]);
    }
});

// GET /api/quiz/questions - random questions fallback
router.get('/quiz/questions', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);
        const premium = await hasPremiumStudyAccess(decoded.id);
        const dailyQuiz = premium ? null : await dailyQuizStats(pool, decoded.id);
        if (dailyQuiz?.remaining === 0) return res.status(402).json({ error: 'Günlük soru hakkınız doldu.', dailyQuiz });
        const limit = Math.min(dailyQuiz?.remaining ?? 20, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));

        const questions = await query(`
            SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e,
                   q.correct_option, q.admin_answer_corrected_at, q.source_content
            FROM users u
            JOIN courses c ON c.department_id=u.department_id AND c.is_active
            JOIN exams e ON e.course_id=c.id AND e.is_active
            JOIN questions q ON q.exam_id=e.id
            WHERE u.id=$1 ORDER BY RANDOM() LIMIT $2
        `, [decoded.id, limit]);

        const formatted = questions.rows.map(formatQuestionForClient).filter(Boolean);
        res.json(formatted);
    } catch (err) {
        console.error('Questions error:', err);
        res.json([]);
    }
});

// POST /api/usage/tick - track usage time
router.post('/usage/tick', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);

        // Check subscription
        const subCheck = await query(`
            SELECT id
            FROM subscriptions s
            WHERE s.user_id = $1
              AND (${accessEnd}) > NOW()
              AND COALESCE(LOWER(status), 'active') NOT IN ('expired', 'cancelled')
        `, [decoded.id]);
        if (subCheck.rows.length > 0 || await getSandboxPremium(decoded.id)) {
            return res.json({ unlimited: true });
        }

        // Log usage (30 seconds per tick)
        await query(`INSERT INTO usage_log (user_id, seconds_used) VALUES ($1, 30)`, [decoded.id]).catch(() => { });

        // Check total usage today
        const usageResult = await query(`SELECT COALESCE(SUM(seconds_used), 0) as total FROM usage_log WHERE user_id = $1 AND DATE(created_at) = CURRENT_DATE`, [decoded.id]);
        const totalUsed = parseInt(usageResult.rows[0]?.total || 0);

        const settingsResult = await query("SELECT value FROM settings WHERE key = 'trial_seconds'").catch(() => ({ rows: [] }));
        const trialSeconds = parseInt(settingsResult.rows[0]?.value || 600);

        if (totalUsed >= trialSeconds) {
            return res.status(402).json({ error: 'Gunluk ucretsiz kullanim sureniz doldu.' });
        }

        res.json({ used: totalUsed, remaining: trialSeconds - totalUsed });
    } catch (err) {
        console.error('Usage tick error:', err);
        res.json({ used: 0, remaining: 600 });
    }
});

// GET /api/analytics - performance stats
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
        const net = Number((correct - (wrong / 4)).toFixed(2));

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
            overall: { total, correct, wrong, rate, net },
            daily: daily.rows,
            perCourse: perCourse.rows
        });
    } catch (err) {
        console.error('Analytics error:', err);
        res.json({ overall: { total: 0, correct: 0, wrong: 0, rate: 0, net: 0 }, daily: [], perCourse: [] });
    }
});

// POST /api/user/change-password
router.post('/user/change-password', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);
        const { currentPassword, newPassword } = req.body;
        if (!currentPassword || !newPassword) return res.json({ error: 'Tum alanlari doldurun.' });
        if (newPassword.length < 6) return res.json({ error: 'Yeni sifre en az 6 karakter olmali.' });
        const userResult = await query('SELECT password_hash FROM users WHERE id = $1', [decoded.id]);
        if (!userResult.rows.length) return res.json({ error: 'Kullanici bulunamadi.' });
        const valid = await bcrypt.compare(currentPassword, userResult.rows[0].password_hash);
        if (!valid) return res.json({ error: 'Mevcut sifre yanlis.' });
        const newHash = await bcrypt.hash(newPassword, 10);
        await query('UPDATE users SET password_hash = $1 WHERE id = $2', [newHash, decoded.id]);
        res.json({ success: true });
    } catch (err) {
        console.error('Change password error:', err);
        res.json({ error: 'Sifre degistirilemedi.' });
    }
});

router.post('/contact', async (req, res) => {
    try {
        const name = String(req.body?.name || '').trim();
        const email = String(req.body?.email || '').trim();
        const subject = String(req.body?.subject || '').trim();
        const message = String(req.body?.message || '').trim();
        const source = String(req.body?.source || '').trim().toLowerCase();

        if (!name || !email || !message) {
            return res.status(400).json({ error: 'Ad, e-posta ve mesaj zorunludur.' });
        }

        const taggedSubject = source
            ? `[${source}] ${subject || 'Iletisim Formu'}`
            : (subject || 'Iletisim Formu');

        await query(
            'INSERT INTO contact_messages (sender_name, sender_email, subject, message) VALUES ($1, $2, $3, $4)',
            [name, email, taggedSubject, message]
        );

        res.json({ success: true, message: 'Mesajiniz iletildi.' });
    } catch (err) {
        console.error('Public contact error:', err);
        res.status(500).json({ error: 'Mesaj gonderilemedi.' });
    }
});

async function attachContactReplies(messages = []) {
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

    return messages.map((message) => {
        const replies = repliesByMessageId.get(message.id) || [];
        const hasUnreadReply = Boolean(message.has_unread_reply)
            || replies.some((reply) => reply.sender_type === 'admin' && !reply.read_at);

        return {
            ...message,
            replies,
            has_unread_reply: hasUnreadReply
        };
    });
}

router.get('/feedback', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);

        const userResult = await query('SELECT email FROM users WHERE id = $1 LIMIT 1', [decoded.id]);
        const userEmail = userResult.rows[0]?.email || null;

        const messagesResult = await query(`
            SELECT
                id,
                subject,
                message,
                admin_reply,
                status,
                created_at,
                reply_read_at,
                (admin_reply IS NOT NULL AND reply_read_at IS NULL) AS has_unread_reply
            FROM contact_messages
            WHERE (
                user_id = $1
                OR ($2::text IS NOT NULL AND LOWER(sender_email) = LOWER($2))
            )
            ORDER BY created_at DESC
        `, [decoded.id, userEmail]);

        const messages = await attachContactReplies(messagesResult.rows);
        const unreadReplies = messages.reduce((count, item) => (
            item.has_unread_reply ? count + 1 : count
        ), 0);

        res.json({
            messages,
            unreadReplies
        });
    } catch (err) {
        console.error('Feedback list error:', err);
        res.status(500).json({ error: 'Geri bildirim gecmisi alinamadi.' });
    }
});

router.post('/feedback/:id/read', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);

        const userResult = await query('SELECT email FROM users WHERE id = $1 LIMIT 1', [decoded.id]);
        const userEmail = userResult.rows[0]?.email || null;

        await query(`
            UPDATE contact_messages
            SET reply_read_at = NOW()
            WHERE id = $1
              AND admin_reply IS NOT NULL
              AND (
                user_id = $2
                OR ($3::text IS NOT NULL AND LOWER(sender_email) = LOWER($3))
              )
        `, [req.params.id, decoded.id, userEmail]);

        await query(`
            UPDATE contact_message_replies
            SET read_at = NOW()
            WHERE message_id = $1
              AND sender_type = 'admin'
              AND read_at IS NULL
        `, [req.params.id]).catch(() => { });

        res.json({ success: true });
    } catch (err) {
        console.error('Feedback read error:', err);
        res.status(500).json({ error: 'Geri bildirim durumu guncellenemedi.' });
    }
});

router.post('/quiz/report', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace(/^Bearer /, '');
        let decoded;
        try { decoded = jwt.verify(token || '', JWT_SECRET); }
        catch { return res.status(401).json({ error: 'Oturum gerekli.' }); }
        const id = String(req.body?.question_id || '').trim();
        const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
        if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) || !reason || reason.length > 1000) {
            return res.status(400).json({ error: 'Soru ve 1-1000 karakterlik aciklama gerekli.' });
        }
        const result = await query(`
            INSERT INTO contact_messages (user_id, sender_name, sender_email, subject, message)
            SELECT u.id, CONCAT_WS(' ', u.first_name, u.last_name), u.email, $3, $4
            FROM users u CROSS JOIN questions q
            WHERE u.id = $1 AND q.id = $2
            RETURNING id
        `, [decoded.id, id, '[question] Hatali soru #' + id.toLowerCase(), reason]);
        if (!result.rowCount) return res.status(404).json({ error: 'Soru bulunamadi.' });
        return res.status(201).json({ success: true });
    } catch (err) {
        console.error('Question report error:', err);
        return res.status(500).json({ error: 'Bildirim gonderilemedi. Tekrar dene.' });
    }
});

// POST /api/feedback
router.post('/feedback', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);
        const { subject, message, thread_id } = req.body;
        if (!message?.trim()) return res.json({ error: 'Mesaj bos olamaz.' });
        const userResult = await query('SELECT email, first_name, last_name FROM users WHERE id = $1', [decoded.id]);
        const user = userResult.rows[0];
        const senderName = user ? `${user.first_name} ${user.last_name}`.trim() : 'Anonim';
        const senderEmail = user?.email || '';

        if (thread_id) {
            const threadResult = await query(`
                SELECT id
                FROM contact_messages
                WHERE id = $1
                  AND (
                    user_id = $2
                    OR ($3::text IS NOT NULL AND LOWER(sender_email) = LOWER($3))
                  )
                LIMIT 1
            `, [thread_id, decoded.id, senderEmail]);

            if (!threadResult.rows.length) {
                return res.status(404).json({ error: 'Geri bildirim konusmasi bulunamadi.' });
            }

            await query(`
                INSERT INTO contact_message_replies (message_id, sender_type, sender_user_id, body)
                VALUES ($1, 'user', $2, $3)
            `, [thread_id, decoded.id, String(message).trim()]);

            await query(`
                UPDATE contact_messages
                SET status = 'unread'
                WHERE id = $1
            `, [thread_id]).catch(() => { });

            return res.json({ success: true, thread_id });
        }

        await query(`
            INSERT INTO contact_messages (user_id, sender_name, sender_email, subject, message)
            VALUES ($1, $2, $3, $4, $5)
        `, [decoded.id, senderName, senderEmail, subject || 'Geri Bildirim', message]);
        res.json({ success: true });
    } catch (err) {
        console.error('Feedback error:', err);
        res.json({ error: 'Geri bildirim gonderilemedi.' });
    }
});

router.delete('/feedback/:id', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);

        const userResult = await query('SELECT email FROM users WHERE id = $1 LIMIT 1', [decoded.id]);
        const senderEmail = String(userResult.rows[0]?.email || '').trim();

        const threadResult = await query(`
            SELECT id
            FROM contact_messages
            WHERE id = $1
              AND (
                user_id = $2
                OR ($3::text <> '' AND LOWER(sender_email) = LOWER($3))
              )
            LIMIT 1
        `, [req.params.id, decoded.id, senderEmail]);

        if (!threadResult.rows.length) {
            return res.status(404).json({ error: 'Geri bildirim konusmasi bulunamadi.' });
        }

        await query('DELETE FROM contact_messages WHERE id = $1', [req.params.id]);
        res.json({ success: true });
    } catch (err) {
        console.error('Feedback delete error:', err);
        res.status(500).json({ error: 'Geri bildirim silinemedi.' });
    }
});

// POST /api/forgot-password
router.post('/forgot-password', async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    if (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Geçerli bir e-posta adresi girin.' });
    }
    if (!hasMailConfig()) return res.status(503).json({ error: 'Şifre sıfırlama e-postası şu anda gönderilemiyor.' });
    const localPart = email.slice(0, email.lastIndexOf('@'));
    const domain = domainToASCII(email.slice(email.lastIndexOf('@') + 1));
    if (!domain) return res.status(400).json({ error: 'Geçerli bir e-posta adresi girin.' });
    const candidates = [email, `${localPart}@${domain}`, `${localPart}@${domainToUnicode(domain)}`].map(value => value.toLowerCase());
    const message = 'Bu e-posta kayıtlıysa şifre sıfırlama e-postası gönderildi.';
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows } = await client.query(`
            SELECT id, email, role, is_active FROM users
            WHERE lower(email) = ANY($1::text[])
            ORDER BY (email = $2) DESC, id LIMIT 2 FOR UPDATE NOWAIT
        `, [candidates, email]);
        const user = rows.find(row => row.email === email) || (rows.length === 1 ? rows[0] : null);
        if (!user?.is_active || user.role === 'admin') {
            await client.query('ROLLBACK');
            return res.json({ message });
        }

        const tempPassword = generateTemporaryPassword();
        const tempHash = await bcrypt.hash(tempPassword, 10);
        await client.query('UPDATE users SET password_hash = $1 WHERE id = $2', [tempHash, user.id]);
        await sendPasswordResetEmail({ to: user.email, temporaryPassword: tempPassword });
        await client.query('COMMIT');
        res.json({ message });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => { });
        console.error('Forgot password error:', err.code || err.name);
        if (err.code === '55P03') {
            return res.status(409).json({ error: 'Bu hesap için başka bir işlem sürüyor. Biraz sonra tekrar deneyin.' });
        }
        res.status(502).json({ error: 'Şifre sıfırlama e-postası gönderilemedi. Tekrar deneyin.' });
    } finally {
        client.release();
    }
});

module.exports = router;




