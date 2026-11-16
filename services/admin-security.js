const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { query } = require('../db-v2');
const { config } = require('../config');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function getClientIp(req) {
    const forwardedFor = String(req.headers['x-forwarded-for'] || '')
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
    const raw = forwardedFor[0] || req.ip || req.socket?.remoteAddress || '';
    return String(raw || '')
        .replace(/^::ffff:/i, '')
        .replace(/^\[|\]$/g, '')
        .trim();
}

function ipv4ToInt(ip) {
    const parts = String(ip || '').split('.');
    if (parts.length !== 4) return null;
    let result = 0n;
    for (const part of parts) {
        if (!/^\d+$/.test(part)) return null;
        const value = Number(part);
        if (value < 0 || value > 255) return null;
        result = (result << 8n) + BigInt(value);
    }
    return result;
}

function normalizeIp(value) {
    return String(value || '')
        .replace(/^::ffff:/i, '')
        .trim()
        .toLowerCase();
}

function matchesCidr(candidateIp, rule) {
    const [network, maskRaw] = String(rule || '').split('/');
    const ipInt = ipv4ToInt(candidateIp);
    const networkInt = ipv4ToInt(network);
    const mask = Number.parseInt(maskRaw, 10);
    if (ipInt === null || networkInt === null || !Number.isInteger(mask) || mask < 0 || mask > 32) {
        return false;
    }
    if (mask === 0) return true;
    const shift = 32n - BigInt(mask);
    return (ipInt >> shift) === (networkInt >> shift);
}

function isIpAllowed(ip, allowlist = config.adminIpAllowlist) {
    const rules = Array.isArray(allowlist) ? allowlist.filter(Boolean) : [];
    if (rules.length === 0) return true;
    const normalizedIp = normalizeIp(ip);
    if (!normalizedIp) return false;
    return rules.some((rule) => {
        const normalizedRule = normalizeIp(rule);
        if (!normalizedRule) return false;
        if (normalizedRule.includes('/')) {
            return matchesCidr(normalizedIp, normalizedRule);
        }
        return normalizedIp === normalizedRule;
    });
}

function isAdminIpAllowed(req) {
    return isIpAllowed(getClientIp(req), config.adminIpAllowlist);
}

function randomBase32Secret(length = 32) {
    const bytes = crypto.randomBytes(length);
    let output = '';
    for (let i = 0; i < length; i += 1) {
        output += BASE32_ALPHABET[bytes[i] % BASE32_ALPHABET.length];
    }
    return output;
}

function base32Decode(value) {
    const normalized = String(value || '')
        .toUpperCase()
        .replace(/[^A-Z2-7]/g, '');
    let bits = '';
    for (const char of normalized) {
        const idx = BASE32_ALPHABET.indexOf(char);
        if (idx === -1) continue;
        bits += idx.toString(2).padStart(5, '0');
    }
    const bytes = [];
    for (let i = 0; i + 8 <= bits.length; i += 8) {
        bytes.push(Number.parseInt(bits.slice(i, i + 8), 2));
    }
    return Buffer.from(bytes);
}

function generateTotpToken(secret, timestamp = Date.now()) {
    const counter = Math.floor(timestamp / 30000);
    const buffer = Buffer.alloc(8);
    buffer.writeBigUInt64BE(BigInt(counter));
    const hmac = crypto.createHmac('sha1', base32Decode(secret)).update(buffer).digest();
    const offset = hmac[hmac.length - 1] & 0x0f;
    const code = (
        ((hmac[offset] & 0x7f) << 24)
        | ((hmac[offset + 1] & 0xff) << 16)
        | ((hmac[offset + 2] & 0xff) << 8)
        | (hmac[offset + 3] & 0xff)
    ) % 1000000;
    return String(code).padStart(6, '0');
}

function verifyTotpToken(secret, token, window = 1) {
    const normalizedToken = String(token || '').replace(/\D/g, '');
    if (normalizedToken.length !== 6 || !secret) return false;
    const now = Date.now();
    for (let offset = -window; offset <= window; offset += 1) {
        const candidate = generateTotpToken(secret, now + (offset * 30000));
        if (crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(normalizedToken))) {
            return true;
        }
    }
    return false;
}

function createOtpauthUrl({ issuer, accountName, secret }) {
    const label = encodeURIComponent(`${issuer}:${accountName}`);
    const queryString = new URLSearchParams({
        secret,
        issuer,
        algorithm: 'SHA1',
        digits: '6',
        period: '30'
    }).toString();
    return `otpauth://totp/${label}?${queryString}`;
}

function challengeSigningKey() {
    return crypto.createHmac('sha256', config.jwtSecret).update('meddoc/admin-2fa-challenge/v1').digest();
}

function createAdminTwoFactorChallenge(user) {
    return jwt.sign({
        type: 'admin_2fa',
        id: user.id,
        email: user.email,
        role: user.role
    }, challengeSigningKey(), { expiresIn: '5m', algorithm: 'HS256' });
}

function verifyAdminTwoFactorChallenge(token) {
    const payload = jwt.verify(String(token || ''), challengeSigningKey(), { algorithms: ['HS256'] });
    if (payload?.type !== 'admin_2fa' || payload?.role !== 'admin' || !payload?.id) {
        throw new Error('INVALID_2FA_CHALLENGE');
    }
    return payload;
}

function buildAuditMetadata(req, extras = {}) {
    return {
        status_code: extras.statusCode,
        params: req.params || {},
        query_keys: Object.keys(req.query || {}),
        body_keys: Object.keys(req.body || {}).filter((key) => !['password', 'current_password', 'new_password', 'otp', 'two_factor_token', 'file_data'].includes(key)),
        ...extras
    };
}

async function writeAdminAuditLog({
    req,
    adminUserId = null,
    action,
    targetType = null,
    targetId = null,
    metadata = {},
    statusCode = null
}) {
    try {
        await query(`
            INSERT INTO admin_audit_logs (
                admin_user_id,
                action,
                target_type,
                target_id,
                ip_address,
                user_agent,
                request_method,
                request_path,
                metadata
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
        `, [
            adminUserId,
            String(action || 'unknown'),
            targetType,
            targetId ? String(targetId) : null,
            req ? getClientIp(req) : null,
            req ? String(req.headers['user-agent'] || '').slice(0, 1000) : null,
            req ? String(req.method || '') : null,
            req ? String(req.originalUrl || req.path || '') : null,
            JSON.stringify(buildAuditMetadata(req || { params: {}, query: {}, body: {} }, { ...metadata, statusCode }))
        ]);
    } catch (error) {
        console.error('Admin audit log write error:', error);
    }
}

module.exports = {
    createAdminTwoFactorChallenge,
    createOtpauthUrl,
    getClientIp,
    isAdminIpAllowed,
    isIpAllowed,
    randomBase32Secret,
    verifyAdminTwoFactorChallenge,
    verifyTotpToken,
    writeAdminAuditLog
};
