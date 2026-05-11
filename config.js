const path = require('path');
require('dotenv').config();

function parseBool(value, fallback = false) {
    if (value === undefined || value === null || value === '') return fallback;
    const normalized = String(value).trim().toLowerCase();
    return ['1', 'true', 'yes', 'on'].includes(normalized);
}

function parseList(value) {
    return String(value || '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
}

function parsePort(value, fallback) {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const nodeEnv = process.env.NODE_ENV || 'development';
const isProduction = nodeEnv === 'production';
const baseUrl = String(process.env.BASE_URL || '').trim();
const databaseUrl = String(process.env.DATABASE_URL || '').trim() || (isProduction ? '' : 'postgresql://postgres:postgres@localhost:5432/meddoc');
const databaseSsl = parseBool(
    process.env.DATABASE_SSL,
    isProduction && !/(^|@)(localhost|127\.0\.0\.1|db)(:\d+)?\//i.test(databaseUrl)
);

const config = {
    nodeEnv,
    isProduction,
    port: parsePort(process.env.PORT, 3000),
    baseUrl: baseUrl || (isProduction ? '' : 'http://localhost:3000'),
    databaseUrl,
    databaseSsl,
    redisUrl: String(process.env.REDIS_URL || '').trim() || (isProduction ? '' : 'redis://localhost:6379'),
    jwtSecret: String(process.env.JWT_SECRET || '').trim(),
    jwtRefreshSecret: String(process.env.JWT_REFRESH_SECRET || '').trim(),
    trustProxy: parseBool(process.env.TRUST_PROXY, isProduction),
    autoMigrate: parseBool(process.env.AUTO_MIGRATE, !isProduction),
    runSubscriptionCron: parseBool(process.env.RUN_SUBSCRIPTION_CRON, !isProduction),
    automaticBackupsEnabled: parseBool(process.env.AUTOMATIC_BACKUPS_ENABLED, !isProduction),
    allowedOrigins: parseList(process.env.ALLOWED_ORIGINS || baseUrl),
    adminIpAllowlist: parseList(process.env.ADMIN_IP_ALLOWLIST),
    uploadsDir: process.env.UPLOADS_DIR
        ? path.resolve(process.env.UPLOADS_DIR)
        : path.join(__dirname, 'public', 'uploads'),
    backupsDir: process.env.BACKUPS_DIR
        ? path.resolve(process.env.BACKUPS_DIR)
        : path.join(__dirname, 'backups'),
    mail: {
        host: String(process.env.SMTP_HOST || '').trim(),
        port: parsePort(process.env.SMTP_PORT, 587),
        secure: parseBool(process.env.SMTP_SECURE, false),
        user: String(process.env.SMTP_USER || '').trim(),
        pass: String(process.env.SMTP_PASS || ''),
        from: String(process.env.SMTP_FROM || '').trim(),
        replyTo: String(process.env.SMTP_REPLY_TO || '').trim()
    },
    seedDefaultAdmin: parseBool(process.env.SEED_DEFAULT_ADMIN, false),
    seedAdminEmail: String(process.env.SEED_ADMIN_EMAIL || '').trim(),
    seedAdminPassword: String(process.env.SEED_ADMIN_PASSWORD || '')
};

function validateRuntimeConfig() {
    const missing = [];

    if (!config.databaseUrl) missing.push('DATABASE_URL');
    if (!config.jwtSecret) missing.push('JWT_SECRET');
    if (!config.jwtRefreshSecret) missing.push('JWT_REFRESH_SECRET');

    if (config.isProduction) {
        if (!config.baseUrl) missing.push('BASE_URL');
        if (!config.redisUrl) missing.push('REDIS_URL');
    }

    if (config.seedDefaultAdmin) {
        if (!config.seedAdminEmail) missing.push('SEED_ADMIN_EMAIL');
        if (!config.seedAdminPassword) missing.push('SEED_ADMIN_PASSWORD');
    }

    if (missing.length > 0) {
        throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
    }
}

module.exports = {
    config,
    parseBool,
    validateRuntimeConfig
};
