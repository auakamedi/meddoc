const express = require('express');
const router = express.Router();
const { z } = require('zod');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { query, pool } = require('../../db-v2');
const { config } = require('../../config');
const { validate } = require('../../middleware/v2/validate');
const { suspendedAccount } = require('../../middleware/v2/account-access');
const { JWT_SECRET, JWT_REFRESH_SECRET } = require('../../middleware/v2/auth');
const { hasMailConfig, sendPasswordResetEmail } = require('../../services/email');
const { writeAdminAuditLog } = require('../../services/admin-security');

// Validation Schemas
const registerSchema = z.object({
    body: z.object({
        email: z.string().email('Geçerli bir e-posta adresi girin'),
        password: z.string().min(6, 'Şifre en az 6 karakter olmalıdır'),
        password_confirmation: z.string({ required_error: 'Şifreyi tekrar girin.' }),
        first_name: z.string().min(2, 'Ad en az 2 karakter olmalıdır'),
        last_name: z.string().min(2, 'Soyad en az 2 karakter olmalıdır')
    }).refine(data => data.password === data.password_confirmation, {
        path: ['password_confirmation'],
        message: 'Şifreler eşleşmiyor. Aynı şifreyi tekrar girin.'
    })
});

const loginSchema = z.object({
    body: z.object({
        email: z.string().email('Geçerli bir e-posta adresi girin'),
        password: z.string().min(6, 'Geçerli bir şifre girin')
    })
});

const refreshSchema = z.object({
    body: z.object({
        refreshToken: z.string().min(1, 'Refresh token gerekli')
    })
});

const adminForgotPasswordSchema = z.object({
    body: z.object({
        email: z.string().email('Gecerli bir e-posta adresi girin')
    })
});

// Helpers
function generateTokens(user) {
    const accessToken = jwt.sign(
        { id: user.id, email: user.email, role: user.role },
        JWT_SECRET,
        { expiresIn: '15m' }
    );
    const refreshToken = jwt.sign(
        { id: user.id },
        JWT_REFRESH_SECRET,
        { expiresIn: '7d' }
    );
    return { accessToken, refreshToken };
}

function generateTemporaryPassword(length = 10) {
    const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let password = '';
    for (let i = 0; i < length; i += 1) {
        password += chars[Math.floor(Math.random() * chars.length)];
    }
    return password;
}

// Routes
router.post('/register', validate(registerSchema), async (req, res) => {
    try {
        const { email, password, first_name, last_name } = req.body;

        const checkUser = await query('SELECT id FROM users WHERE email = $1', [email]);
        if (checkUser.rows.length > 0) {
            return res.status(400).json({ error: 'Bu e-posta adresiyle kayıtlı bir hesap zaten var.' });
        }

        const password_hash = await bcrypt.hash(password, 10);

        const result = await query(`
            INSERT INTO users (email, password_hash, first_name, last_name)
            VALUES ($1, $2, $3, $4) RETURNING id, email, first_name, last_name, role
        `, [email, password_hash, first_name, last_name]);

        const newUser = result.rows[0];
        const { accessToken, refreshToken } = generateTokens(newUser);

        // Store refresh token
        await query(`
            INSERT INTO refresh_tokens (user_id, token, expires_at)
            VALUES ($1, $2, NOW() + INTERVAL '7 days')
        `, [newUser.id, refreshToken]);

        res.status(201).json({
            message: 'Kayıt başarılı',
            accessToken,
            refreshToken,
            user: newUser
        });
    } catch (err) {
        console.error('Register error:', err);
        res.status(500).json({ error: 'Kayıt sırasında bir hata oluştu' });
    }
});

router.post('/login', validate(loginSchema), async (req, res) => {
    try {
        const email = String(req.body?.email || '').trim().toLowerCase();
        const password = String(req.body?.password || '').trim();

        const result = await query('SELECT * FROM users WHERE LOWER(email) = $1', [email]);
        const user = result.rows[0];

        if (!user || !(await bcrypt.compare(password, user.password_hash))) {
            return res.status(401).json({ error: 'Geçersiz e-posta veya şifre' });
        }

        if (!user.is_active) {
            return suspendedAccount(res);
        }

        if (user.role === 'admin') return res.status(403).json({ error: 'Yönetici girişi için yönetim panelini kullanın.' });

        const { accessToken, refreshToken } = generateTokens(user);

        // Store refresh token
        await query(`
            INSERT INTO refresh_tokens (user_id, token, expires_at)
            VALUES ($1, $2, NOW() + INTERVAL '7 days')
        `, [user.id, refreshToken]);

        // Update last login
        await query('UPDATE users SET last_login = NOW() WHERE id = $1', [user.id]);

        const {id, first_name, last_name, role, university_id, department_id} = user;
        res.status(200).json({ accessToken, refreshToken, user: {id, email, first_name, last_name, role, university_id, department_id} });
    } catch (err) {
        console.error('Login error:', err);
        res.status(500).json({ error: 'Giriş sırasında bir hata oluştu' });
    }
});

router.post('/refresh', validate(refreshSchema), async (req, res) => {
    const { refreshToken } = req.body;
    try {
        const tokenData = await query('SELECT user_id FROM refresh_tokens WHERE token = $1 AND expires_at > NOW()', [refreshToken]);
        if (tokenData.rows.length === 0) {
            return res.status(403).json({ error: 'Geçersiz veya süresi dolmuş refresh token.' });
        }

        const user_id = tokenData.rows[0].user_id;

        jwt.verify(refreshToken, JWT_REFRESH_SECRET, async (err, decoded) => {
            if (err) return res.status(403).json({ error: 'Geçersiz refresh token.' });

            const userResult = await query('SELECT id, email, role, is_active FROM users WHERE id = $1', [user_id]);
            const user = userResult.rows[0];

            if (!user) return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });

            if (!user.is_active) return suspendedAccount(res);
            if (user.role === 'admin') return res.status(403).json({ error: 'Yönetim panelinden yeniden giriş yapın.' });

            const { accessToken: newAccessToken, refreshToken: newRefreshToken } = generateTokens(user);

            // Replace token in DB
            await query('DELETE FROM refresh_tokens WHERE token = $1', [refreshToken]);
            await query(`
                INSERT INTO refresh_tokens (user_id, token, expires_at)
                VALUES ($1, $2, NOW() + INTERVAL '7 days')
            `, [user.id, newRefreshToken]);

            res.status(200).json({ accessToken: newAccessToken, refreshToken: newRefreshToken });
        });
    } catch (err) {
        console.error('Refresh token error:', err);
        res.status(500).json({ error: 'Token yenileme sırasında bir hata oluştu.' });
    }
});

router.post('/admin/forgot-password', validate(adminForgotPasswordSchema), async (req, res) => {
    const client = await pool.connect();
    try {
        if (!hasMailConfig()) {
            return res.status(500).json({ error: 'SMTP ayarlari eksik. Admin sifre yenileme kullanilamiyor.' });
        }

        const email = String(req.body.email || '').trim().toLowerCase();
        const result = await client.query(`
            SELECT id, email, role, is_active
            FROM users
            WHERE LOWER(email) = $1
            LIMIT 1
        `, [email]);

        const user = result.rows[0];
        const genericMessage = 'Eger bu e-posta ile kayitli aktif bir admin hesabi varsa, yeni gecici sifre e-posta adresine gonderildi.';

        if (!user || user.role !== 'admin' || !user.is_active) {
            await writeAdminAuditLog({
                req,
                action: 'admin_forgot_password_denied',
                targetType: 'auth',
                targetId: user?.id || null,
                metadata: { email, reason: !user ? 'not_found' : user.role !== 'admin' ? 'not_admin' : 'inactive' },
                statusCode: 200
            });
            return res.status(200).json({ success: true, message: genericMessage });
        }

        const temporaryPassword = generateTemporaryPassword();
        const passwordHash = await bcrypt.hash(temporaryPassword, 10);
        await client.query('BEGIN');
        await client.query('UPDATE users SET password_hash = $2 WHERE id = $1', [user.id, passwordHash]);
        await sendPasswordResetEmail({
            to: user.email,
            temporaryPassword,
            appName: 'Acik ve Uzaktan Akademi Admin Paneli',
            loginUrl: `${config.baseUrl || 'http://localhost:3000'}/admin`
        });
        await client.query('COMMIT');

        await writeAdminAuditLog({
            req,
            action: 'admin_forgot_password_sent',
            targetType: 'auth',
            targetId: user.id,
            metadata: { email },
            statusCode: 200
        });

        res.status(200).json({ success: true, message: genericMessage });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => { });
        console.error('Admin forgot password error:', err);
        if (err.code === 'EAUTH') {
            return res.status(502).json({ error: 'SMTP giris bilgileri gecersiz. Mail ayarlari duzeltilmeden sifre yenileme e-postasi gonderilemez.' });
        }
        res.status(500).json({ error: 'Admin sifre yenileme sirasinda bir hata olustu.' });
    } finally {
        client.release();
    }
});

module.exports = router;
