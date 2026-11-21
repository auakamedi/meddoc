const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { query, pool } = require('../db-v2');
const { config } = require('../config');
const { hasMailConfig, sendPasswordResetEmail } = require('./email');

const enabled = () => config.isProduction || process.env.ADMIN_ACCESS_ENABLED === 'true';
const gateCookie = '__Host-meddoc_admin_gate';
const browserCookie = '__Host-meddoc_admin_browser';
const browserKey = Symbol('adminBrowser');
const deviceCookie = '__Host-meddoc_admin_device';
const gateDuration = 12 * 60 * 60;
const deviceDuration = 180 * 24 * 60 * 60;
const secret = () => crypto.createHmac('sha256', config.jwtSecret).update('admin-access/v1').digest();
const digest = value => crypto.createHmac('sha256', secret()).update(String(value)).digest('hex');
const ipAddress = req => String(req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
const agent = req => digest(req.get('user-agent') || '');

function cookie(req, name) {
    return String(req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith(name + '='))?.slice(name.length + 1);
}

function setCookie(res, name, value, maxAge) {
    res.append('Set-Cookie', `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`);
}

function codeMatches(input, name) {
    if (typeof input !== 'string' || !/^\d{11}$/.test(input)) return false;
    const [salt, hash] = String(process.env[name] || '').split(':');
    if (!salt || !/^[a-f0-9]{128}$/.test(hash || '')) return false;
    const actual = crypto.scryptSync(input, salt, 64);
    return crypto.timingSafeEqual(actual, Buffer.from(hash, 'hex'));
}

async function initializeAdminAccess() {
    if (!enabled()) return;
    for (const name of ['ADMIN_ENTRY_CODE_HASH', 'ADMIN_DEVICE_CODE_HASH']) {
        if (!/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(process.env[name] || '')) throw Error('Admin access hash configuration missing');
    }
    await query(`CREATE TABLE IF NOT EXISTS admin_access_blocks (
        ip TEXT PRIMARY KEY, reason TEXT NOT NULL, blocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS admin_access_devices (
        token_hash TEXT PRIMARY KEY, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        credential_hash TEXT NOT NULL, agent_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), expires_at TIMESTAMPTZ NOT NULL
    );
    CREATE INDEX IF NOT EXISTS admin_access_devices_user ON admin_access_devices(user_id);
    CREATE TABLE IF NOT EXISTS admin_access_failures (
        ip TEXT PRIMARY KEY, failures INTEGER NOT NULL DEFAULT 0,
        window_start TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`);
}

async function blockIp(req, reason) {
    const ip = browserIdentity(req);
    await query('INSERT INTO admin_access_blocks(ip,reason) VALUES($1,$2) ON CONFLICT(ip) DO NOTHING', [ip, reason]);
}

function browserIdentity(req, res) {
    if (req[browserKey]) return req[browserKey];
    let token = cookie(req, browserCookie);
    try {
        token = jwt.verify(token, secret(), { algorithms: ['HS256'], audience: 'admin-browser' }).id;
        if (!/^[a-f0-9]{64}$/.test(token || '')) throw Error('Invalid browser');
    } catch {
        token = crypto.randomBytes(32).toString('hex');
        if (res) setCookie(res, browserCookie, jwt.sign({ id: token }, secret(),
            { algorithm: 'HS256', audience: 'admin-browser', expiresIn: deviceDuration }), deviceDuration);
    }
    return req[browserKey] = 'browser:' + digest(token);
}

function deny(res, code = 'ADMIN_IP_BLOCKED', status = 403) {
    return res.status(status).json({ code, error: 'Yönetim erişimine izin verilmiyor.' });
}

async function allowedNetwork(req, res) {
    if (!enabled()) return true;
    res.set('Cache-Control', 'no-store');
    const ip = browserIdentity(req, res);
    const blocked = await query('SELECT 1 FROM admin_access_blocks WHERE ip=$1', [ip]);
    if (blocked.rowCount) { deny(res); return false; }
    return true;
}

function hasGate(req) {
    if (!enabled()) return true;
    try {
        const value = jwt.verify(cookie(req, gateCookie), secret(), { algorithms: ['HS256'], audience: 'admin-entry' });
        return value.agent === agent(req);
    } catch { return false; }
}

async function requireGate(req, res) {
    if (!await allowedNetwork(req, res)) return false;
    if (hasGate(req)) return true;
    deny(res, 'ADMIN_GATE_REQUIRED');
    return false;
}

async function preflightAdminApi(req, res, next) {
    try {
        if (!await requireGate(req, res)) return;
        return next();
    } catch (error) { next(error); }
}

function sameOrigin(req) {
    if (req.get('sec-fetch-site') === 'cross-site') return false;
    try { return new URL(req.get('origin')).origin === new URL(config.baseUrl).origin; } catch { return false; }
}

async function handleAdminPage(req, res, next) {
    if (!enabled()) return next();
    try {
        res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
        if (!await allowedNetwork(req, res)) return;
        if (req.path.toLowerCase() === '/access' && req.method === 'POST') {
            if (!sameOrigin(req)) return deny(res);
            if (!codeMatches(req.body?.code, 'ADMIN_ENTRY_CODE_HASH')) {
                await blockIp(req, 'wrong_entry_code');
                return deny(res);
            }
            const token = jwt.sign({ agent: agent(req) }, secret(),
                { algorithm: 'HS256', audience: 'admin-entry', expiresIn: gateDuration });
            setCookie(res, gateCookie, token, gateDuration);
            return res.json({ success: true });
        }
        if (hasGate(req)) return next();
        if (req.method === 'GET' && (!path.extname(req.path) || req.path.toLowerCase() === '/index.html')) {
            return res.type('html').send(fs.readFileSync(path.join(__dirname, '..', 'views', 'admin-access.html'), 'utf8'));
        }
        return deny(res, 'ADMIN_GATE_REQUIRED');
    } catch (error) { next(error); }
}

async function trustedDevice(req, user) {
    if (!enabled()) return true;
    const token = cookie(req, deviceCookie);
    if (!/^[a-f0-9]{64}$/.test(token || '')) return false;
    const result = await query(`SELECT 1 FROM admin_access_devices WHERE token_hash=$1 AND user_id=$2
        AND credential_hash=$3 AND agent_hash=$4 AND expires_at>NOW()`,
    [digest(token), user.id, digest(user.password_hash), agent(req)]);
    return result.rowCount > 0;
}

async function deviceStatus(req, res, next) {
    try {
        if (!await requireGate(req, res)) return;
        const { rows: [user] } = await query('SELECT id,role,is_active,password_hash FROM users WHERE id=$1', [req.user.id]);
        if (!user?.is_active || user.role !== 'admin') return deny(res);
        if (req.method === 'POST') {
            if (!sameOrigin(req)) return deny(res);
            if (!codeMatches(req.body?.code, 'ADMIN_DEVICE_CODE_HASH')) {
                await blockIp(req, 'wrong_device_code');
                return deny(res);
            }
            const token = crypto.randomBytes(32).toString('hex');
            await query('DELETE FROM admin_access_devices WHERE expires_at<=NOW() OR (user_id=$1 AND credential_hash<>$2)', [user.id, digest(user.password_hash)]);
            await query(`INSERT INTO admin_access_devices(token_hash,user_id,credential_hash,agent_hash,expires_at)
                VALUES($1,$2,$3,$4,NOW()+INTERVAL '180 days')`, [digest(token), user.id, digest(user.password_hash), agent(req)]);
            setCookie(res, deviceCookie, token, deviceDuration);
            return res.json({ trusted: true });
        }
        return res.json({ trusted: await trustedDevice(req, user) });
    } catch (error) { next(error); }
}

async function requireAdminDevice(req, res, next) {
    if (!enabled()) return next();
    try {
        if (!await requireGate(req, res)) return;
        if (!req.accountSession || req.accountSession.role !== 'admin') return deny(res, 'ADMIN_LOGIN_REQUIRED', 401);
        const { rows: [user] } = await query('SELECT id,password_hash FROM users WHERE id=$1', [req.accountSession.id]);
        if (!user || !await trustedDevice(req, user)) return deny(res, 'ADMIN_DEVICE_REQUIRED');
        return next();
    } catch (error) { next(error); }
}

async function failedPassword(req) {
    if (!enabled()) return;
    const result = await query(`INSERT INTO admin_access_failures(ip,failures) VALUES($1,1)
        ON CONFLICT(ip) DO UPDATE SET failures=CASE WHEN admin_access_failures.window_start<NOW()-INTERVAL '15 minutes'
            THEN 1 ELSE admin_access_failures.failures+1 END,
            window_start=CASE WHEN admin_access_failures.window_start<NOW()-INTERVAL '15 minutes' THEN NOW() ELSE admin_access_failures.window_start END
        RETURNING failures`, [browserIdentity(req)]);
    if (result.rows[0].failures >= 5) await blockIp(req, 'repeated_password_failure');
}

async function clearFailedPasswords(req) {
    if (enabled()) await query('DELETE FROM admin_access_failures WHERE ip=$1', [browserIdentity(req)]);
}

async function recoverAdmin(req, res, user, input) {
    if (!/^\d{11}$/.test(input || '')) return false;
    if (!codeMatches(input, 'ADMIN_ENTRY_CODE_HASH') && !codeMatches(input, 'ADMIN_DEVICE_CODE_HASH')) return false;
    if (!hasMailConfig()) { res.status(503).json({ error: 'E-posta hizmeti şu anda kullanılamıyor.' }); return true; }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE NOWAIT', [user.id]);
        const recent = await client.query(`SELECT 1 FROM admin_audit_logs WHERE admin_user_id=$1
            AND action='admin_code_recovery' AND created_at>NOW()-INTERVAL '15 minutes' LIMIT 1`, [user.id]);
        if (recent.rowCount) { await client.query('ROLLBACK'); res.status(429).json({ error: 'Yeni şifre isteği kısa süre önce işlendi. E-postanızı kontrol edin.' }); return true; }
        const password = crypto.randomBytes(18).toString('base64url');
        await client.query('UPDATE users SET password_hash=$2 WHERE id=$1', [user.id, await bcrypt.hash(password, 12)]);
        await client.query('DELETE FROM refresh_tokens WHERE user_id=$1', [user.id]);
        await client.query('DELETE FROM admin_access_devices WHERE user_id=$1', [user.id]);
        await sendPasswordResetEmail({ to: user.email, temporaryPassword: password, appName: 'Yönetim Paneli', loginUrl: config.baseUrl + '/admin' });
        await client.query(`INSERT INTO admin_audit_logs(admin_user_id,action,target_type,target_id,ip_address,metadata)
            VALUES($1,'admin_code_recovery','auth',$1::text,$2,'{}')`, [user.id, ipAddress(req)]);
        await client.query('COMMIT');
        res.json({ recovery_sent: true, message: 'Yeni şifreniz yönetici e-posta adresinize gönderildi.' });
        return true;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally { client.release(); }
}

module.exports = { hasGate, enabled, initializeAdminAccess, handleAdminPage, requireGate, preflightAdminApi, deviceStatus, requireAdminDevice,
    failedPassword, clearFailedPasswords, recoverAdmin, codeMatches, blockIp, trustedDevice };
