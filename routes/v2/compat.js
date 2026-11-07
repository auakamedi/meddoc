const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { query, pool } = require('../../db-v2');
const { cancelSubscription: cancelLemonSubscription, createCheckout, verifyWebhookSignature } = require('../../services/lemon-squeezy');
const { hasMailConfig, sendPasswordResetEmail } = require('../../services/email');
const { config } = require('../../config');
const {
    createAdminTwoFactorChallenge,
    verifyAdminTwoFactorChallenge,
    verifyTotpToken,
    writeAdminAuditLog
} = require('../../services/admin-security');

const {normalizeStoredQuestion}=require('../../services/question-presentation');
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

function createSessionToken(user) {
    return jwt.sign(
        { id: user.id, email: user.email, role: user.role },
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

    return {
        id: questionRow.id,
        question_text: questionRow.question_text,
        options: normalized.options,
        correct_idx: normalized.correctIdx,
        option_labels: normalized.labels,
        source_media: questionRow.source_content?.media || [],
        answer_known: normalized.answerKnown,
        source_note: questionRow.source_content?.retained_from_previous_source ? 'Kaynağın önceki aktarımından korunmuş soru; güncel puanlamaya katılmaz.' : '',
        source_url: questionRow.source_content?.source_page || null,
        explanation: questionRow.explanation || ''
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

        if (!user || !(await bcrypt.compare(password, user.password_hash))) {
            if (user?.role === 'admin') {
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
            return res.status(403).json({ error: 'Hesab\u0131n\u0131z ask\u0131ya al\u0131nm\u0131\u015f.' });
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
        delete user.password_hash;

        res.json({ token, user });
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
        if (!user.admin_two_factor_enabled || !user.admin_two_factor_secret) {
            return res.status(400).json({ error: 'Bu admin hesabi icin 2FA etkin degil.' });
        }
        if (!verifyTotpToken(user.admin_two_factor_secret, otp)) {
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

        const token = createSessionToken(user);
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
        const { email, password, name, school_key, department_idx } = req.body;
        if (!email || !password) return res.status(400).json({ error: 'E-posta ve \u015fifre gereklidir.' });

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
                COUNT(q.id) AS question_count
            FROM universities u
            LEFT JOIN departments d ON d.university_id = u.id
            LEFT JOIN courses c ON c.department_id = d.id
            LEFT JOIN exams e ON e.course_id = c.id
            LEFT JOIN questions q ON q.exam_id = e.id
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
                COUNT(q.id) AS question_count
            FROM exams e
            JOIN courses c ON c.id = e.course_id
            JOIN departments d ON d.id = c.department_id
            LEFT JOIN questions q ON q.exam_id = e.id
        `;
        const groupOrder = `
            GROUP BY e.id, e.title, e.exam_year_label, e.exam_type, c.name, c.year_number, c.semester, c.year_label
            HAVING COUNT(q.id) > 0
            ORDER BY c.year_number NULLS LAST, c.semester NULLS LAST, c.name, e.exam_year_start DESC NULLS LAST, e.exam_year_label DESC NULLS LAST, e.exam_type
        `;

        if (deptId) {
            exams = await query(`${baseSelect} WHERE d.id = $1 ${groupOrder}`, [deptId]);
        } else if (uniId) {
            exams = await query(`${baseSelect} WHERE d.university_id = $1 ${groupOrder}`, [uniId]);
        } else {
            exams = await query(`${baseSelect} ${groupOrder}`);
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
            SELECT id, question_text, option_a, option_b, option_c, option_d, option_e, correct_option, source_content
            FROM questions
            WHERE exam_id = $1
            ORDER BY question_no NULLS LAST, id${limitClause}
        `, params);

        const formatted = questions.rows.map(formatQuestionForClient).filter(Boolean);

        res.json(formatted);
    } catch (err) {
        console.error('Exam questions error:', err);
        res.status(500).json({ error: 'S\u0131nav sorular\u0131 y\u00fcklenemedi' });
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
            quickReviewResult,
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
                HAVING COUNT(*) >= 2
                ORDER BY wrong_rate DESC NULLS LAST, total DESC
                LIMIT 6
            `, [userId]),
            query(`
                SELECT COUNT(*)::int AS total
                FROM (
                    SELECT DISTINCT ON (question_id) question_id
                    FROM user_answers
                    WHERE user_id = $1
                    ORDER BY question_id, answered_at DESC, id DESC
                ) latest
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

        const quickActions = [
            {
                key: 'quick_review',
                title: '20 Dakikalık Hızlı Tekrar',
                description: 'Yakında tekrar edilmesi gereken ve son dönemde zorlandığın sorular.',
                cta: 'Hemen Başla',
                count: Math.min(20, Math.max(dueReviews, 10))
            },
            {
                key: 'mistakes_7d',
                title: 'Son 7 Günün Yanlışları',
                description: 'Son yanlış yaptığın soruları taze hafızada tekrar et.',
                cta: 'Yanlışları Tekrar Et',
                count: recentMistakes
            },
            {
                key: 'weak_topics',
                title: 'Sadece Zayıf Konular',
                description: 'Ders bazlı zayıf alanlarını hedefleyen soru seti.',
                cta: 'Zayıf Konulara Git',
                count: weakCourses.reduce((sum, item) => sum + item.wrong, 0)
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

        if (scenario === 'mistakes_7d') {
            const result = await query(`
                SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e, q.correct_option, q.source_content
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
            const weakCourses = await query(`
                SELECT course_name
                FROM user_answers
                WHERE user_id = $1
                  AND course_name IS NOT NULL
                  AND course_name <> ''
                  AND answered_at >= NOW() - INTERVAL '30 days'
                GROUP BY course_name
                HAVING COUNT(*) >= 2
                ORDER BY (SUM(CASE WHEN is_correct THEN 0 ELSE 1 END)::numeric / NULLIF(COUNT(*), 0)) DESC NULLS LAST, COUNT(*) DESC
                LIMIT 2
            `, [userId]);
            const names = weakCourses.rows.map((row) => row.course_name);
            if (names.length > 0) {
                const result = await query(`
                    SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e, q.correct_option, q.source_content
                    FROM questions q
                    JOIN exams e ON e.id = q.exam_id
                    JOIN courses c ON c.id = e.course_id
                    WHERE c.name = ANY($1)
                    ORDER BY RANDOM()
                    LIMIT $2
                `, [names, limit]);
                rows = result.rows;
            }
        } else {
            const result = await query(`
                SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e, q.correct_option, q.source_content
                FROM user_question_reviews r
                JOIN questions q ON q.id = r.question_id
                WHERE r.user_id = $1
                  AND r.next_review_at <= NOW()
                ORDER BY r.next_review_at ASC, r.updated_at DESC
                LIMIT $2
            `, [userId, limit]).catch(() => ({ rows: [] }));
            rows = result.rows;

            if (rows.length === 0) {
                const fallback = await query(`
                    SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e, q.correct_option, q.source_content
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

        const formatted = rows.map(formatQuestionForClient).filter(Boolean);
        res.json(formatted);
    } catch (err) {
        console.error('Review queue error:', err);
        res.status(500).json({ error: 'Tekrar kuyruğu alınamadı.' });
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
            SELECT id, provider, start_date, end_date, auto_renew, cancelled_at, customer_portal_url, update_payment_method_url
            FROM subscriptions
            WHERE user_id = $1
              AND end_date > NOW()
              AND COALESCE(LOWER(status), 'active') NOT IN ('expired', 'cancelled')
            ORDER BY end_date DESC
            LIMIT 1
        `, [user.id]);
        const hasActiveSubscription = subCheck.rows.length > 0;
        const activeSub = subCheck.rows[0] || null;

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

        res.json({ user, hasActiveSubscription, trialSeconds, todayUsage, subscription_started_at, subscription_end_date, subscription_cancelled, subscription_days_remaining, subscription_provider, subscription_manage_url, subscription_update_payment_url });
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

        const subResult = await query(`
            SELECT id, provider, provider_subscription_id, end_date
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
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });
        const decoded = jwt.verify(token, JWT_SECRET);
        const { question_id, selected_idx, time_spent_seconds = 0 } = req.body;

        // Get question
        const qResult = await query(`
            SELECT id, question_text, option_a, option_b, option_c, option_d, option_e, correct_option, source_content
            FROM questions
            WHERE id = $1
        `, [question_id]);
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

        // Save attempt
        await query(`
            INSERT INTO user_answers (user_id, question_id, selected_idx, correct_idx, is_correct, course_name)
            VALUES ($1, $2, $3, $4, $5, $6)
        `, [decoded.id, question_id, selected_idx, correctIdx, isCorrect, courseName]).catch(() => { });

        await query(`
            INSERT INTO user_question_attempts (user_id, question_id, selected_option, is_correct, time_spent_seconds)
            VALUES ($1, $2, $3, $4, $5)
        `, [decoded.id, question_id, String(selected_idx), isCorrect, Math.max(0, Number(time_spent_seconds) || 0)]).catch(() => { });

        res.json({
            correct: isCorrect,
            correct_idx: correctIdx,
            explanation: q.explanation || (isCorrect ? '' : `Dogru cevap: ${correctLetter}`)
        });
    } catch (err) {
        console.error('Answer error:', err);
        res.status(500).json({ error: 'Cevap kaydedilemedi' });
    }
});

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

        const mistakes = result.rows.map(m => {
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
        }).filter(m => m.options.length >= 2);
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
        const limit = req.query.limit || 10;

        const result = await query(`
            SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e, q.correct_option, q.source_content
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
        const limit = req.query.limit || 10;

        const userResult = await query('SELECT university_id FROM users WHERE id = $1', [decoded.id]);
        const uniId = userResult.rows[0]?.university_id;

        let questions;
        if (uniId) {
            questions = await query(`
                SELECT q.id, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e, q.correct_option, q.source_content FROM questions q
                JOIN exams e ON e.id = q.exam_id JOIN courses c ON c.id = e.course_id
                JOIN departments d ON d.id = c.department_id
                WHERE d.university_id = $1 ORDER BY RANDOM() LIMIT $2
            `, [uniId, limit]);
        } else {
            questions = await query('SELECT id, question_text, option_a, option_b, option_c, option_d, option_e, correct_option, source_content FROM questions ORDER BY RANDOM() LIMIT $1', [limit]);
        }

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
            FROM subscriptions
            WHERE user_id = $1
              AND end_date > NOW()
              AND COALESCE(LOWER(status), 'active') NOT IN ('expired', 'cancelled')
        `, [decoded.id]);
        if (subCheck.rows.length > 0) return res.json({ unlimited: true });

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

function mapLemonStatusToLocalStatus(eventName, providerStatus) {
    const normalizedProviderStatus = String(providerStatus || '').trim().toLowerCase();
    if (eventName === 'subscription_expired' || normalizedProviderStatus === 'expired') {
        return 'expired';
    }

    if (
        eventName === 'subscription_cancelled'
        || normalizedProviderStatus === 'cancelled'
        || normalizedProviderStatus === 'unpaid'
        || normalizedProviderStatus === 'past_due'
    ) {
        return 'cancelled';
    }

    return 'active';
}

async function getPremiumPlanIdForWebhook() {
    const result = await query(`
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

async function syncV2Subscription({ userId, subscriptionId, status, startDate, endDate }) {
    if (!userId) return;

    const premiumPlanId = await getPremiumPlanIdForWebhook();
    if (!premiumPlanId) {
        console.warn('Premium plan missing while syncing webhook subscription for user:', userId);
        return;
    }

    const localStatus = ['active', 'cancelled', 'expired'].includes(String(status || '').toLowerCase())
        ? String(status).toLowerCase()
        : mapLemonStatusToLocalStatus('', status);
    const resolvedStartDate = startDate || new Date().toISOString();
    const resolvedEndDate = endDate
        || (localStatus === 'active'
            ? new Date(Date.now() + (30 * 24 * 60 * 60 * 1000)).toISOString()
            : new Date().toISOString());

    const existing = subscriptionId
        ? await query(`
            SELECT id
            FROM user_subscriptions
            WHERE payment_provider_id = $1
            ORDER BY created_at DESC
            LIMIT 1
        `, [String(subscriptionId)])
        : await query(`
            SELECT id
            FROM user_subscriptions
            WHERE user_id = $1
            ORDER BY created_at DESC
            LIMIT 1
        `, [userId]);

    if (existing.rows.length > 0) {
        await query(`
            UPDATE user_subscriptions
            SET user_id = $1,
                plan_id = $2,
                status = $3,
                starts_at = COALESCE($4, starts_at),
                expires_at = COALESCE($5, expires_at),
                payment_provider_id = COALESCE($6, payment_provider_id)
            WHERE id = $7
        `, [
            userId,
            premiumPlanId,
            localStatus,
            resolvedStartDate,
            resolvedEndDate,
            subscriptionId ? String(subscriptionId) : null,
            existing.rows[0].id
        ]);
        return;
    }

    await query(`
        INSERT INTO user_subscriptions (
            user_id, plan_id, status, starts_at, expires_at, payment_provider_id
        )
        VALUES ($1, $2, $3, $4, $5, $6)
    `, [
        userId,
        premiumPlanId,
        localStatus,
        resolvedStartDate,
        resolvedEndDate,
        subscriptionId ? String(subscriptionId) : null
    ]);
}

async function upsertLemonSubscription({ userId, subscriptionId, attributes, eventName }) {
    if (!userId || !subscriptionId) return;

    const status = mapLemonStatusToLocalStatus(eventName, attributes.status);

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
        await syncV2Subscription({
            userId,
            subscriptionId,
            status,
            startDate,
            endDate
        });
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

    await syncV2Subscription({
        userId,
        subscriptionId,
        status,
        startDate,
        endDate
    });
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

// POST /api/payment/initialize - Lemon Squeezy hosted checkout
router.post('/payment/initialize', async (req, res) => {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) return res.status(401).json({ error: 'Token gerekli' });

        const decoded = jwt.verify(token, JWT_SECRET);
        const userResult = await query('SELECT id, email, first_name, last_name FROM users WHERE id = $1', [decoded.id]);
        if (!userResult.rows.length) return res.status(404).json({ error: 'Kullanici bulunamadi' });

        const user = userResult.rows[0];
        const fullName = `${user.first_name || ''} ${user.last_name || ''}`.trim() || 'Meddoc Kullanicisi';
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
            return res.status(502).json({ error: 'Checkout URL alinamadi.' });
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
        res.status(statusCode).json({ error: 'Odeme baslatilamadi', details });
    }
});

// POST /api/payment/webhook - Lemon Squeezy webhook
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
        res.status(statusCode).json({ error: 'Webhook islenemedi' });
    }
});

// POST /api/forgot-password
router.post('/forgot-password', async (req, res) => {
    const client = await pool.connect();
    try {
        const { email } = req.body;
        if (!email) return res.json({ error: 'E-posta gerekli.' });
        const userResult = await client.query('SELECT id, email FROM users WHERE email = $1', [email]);
        if (!userResult.rows.length) {
            return res.json({ message: 'Eger bu e-posta kayitliysa, yeni sifre e-posta adresinize gonderildi.' });
        }

        if (!hasMailConfig()) {
            console.error('Forgot password mail config missing.');
            return res.status(500).json({ error: 'Sifre sifirlama e-postasi gonderilemedi.' });
        }

        const tempPassword = generateTemporaryPassword();
        const tempHash = await bcrypt.hash(tempPassword, 10);
        await client.query('BEGIN');
        await client.query('UPDATE users SET password_hash = $1 WHERE email = $2', [tempHash, email]);
        await sendPasswordResetEmail({ to: email, temporaryPassword: tempPassword });
        await client.query('COMMIT');
        res.json({ message: 'Eger bu e-posta kayitliysa, yeni sifre e-posta adresinize gonderildi.' });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => { });
        console.error('Forgot password error:', err);
        if (err.code === 'EAUTH') {
            return res.status(502).json({ error: 'SMTP giris bilgileri gecersiz. Mail ayarlari duzeltilmeden sifre sifirlama e-postasi gonderilemez.' });
        }
        res.status(500).json({ error: 'Sifre sifirlama e-postasi gonderilemedi.' });
    } finally {
        client.release();
    }
});

module.exports = router;




