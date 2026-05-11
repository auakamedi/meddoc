require('dotenv').config();
const express = require('express');
const path = require('path');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { migrateV2, query } = require('./db-v2');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({
    limit: '200mb',
    verify: (req, res, buf) => {
        req.rawBody = buf.toString('utf8');
    }
}));
app.use(express.urlencoded({
    extended: true,
    limit: '200mb',
    verify: (req, res, buf) => {
        req.rawBody = buf.toString('utf8');
    }
}));

app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'", 'https://cdn.jsdelivr.net', 'https://app.lemonsqueezy.com'],
            scriptSrcAttr: ["'unsafe-inline'"],
            styleSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://fonts.googleapis.com'],
            fontSrc: ["'self'", 'https://cdn.jsdelivr.net', 'https://fonts.gstatic.com'],
            imgSrc: ["'self'", 'data:', 'https:'],
            connectSrc: ["'self'", 'https://api.lemonsqueezy.com', 'https://app.lemonsqueezy.com'],
            frameSrc: ["'self'", 'https://app.lemonsqueezy.com']
        }
    },
    crossOriginEmbedderPolicy: false
}));

const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 200,
    skip: (req) => req.path.startsWith('/v1/admin'),
    message: { error: 'Cok fazla istek. Lutfen bekleyin.' }
});
const authLoginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 8,
    message: { error: 'Cok fazla giris denemesi.' }
});
const authRegisterLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    message: { error: 'Cok fazla kayit denemesi.' }
});

app.use((req, res, next) => {
    if (req.path.startsWith('/api/auth/') || req.path === '/api/v1/auth/login') {
        return authLoginLimiter(req, res, next);
    }
    if (req.path === '/api/register' || req.path === '/api/v1/auth/register') {
        return authRegisterLimiter(req, res, next);
    }
    if (req.path.startsWith('/api/')) {
        return apiLimiter(req, res, next);
    }
    return next();
});

let maintenanceCache = { value: false, checkedAt: 0 };
app.use(async (req, res, next) => {
    try {
        if (req.path.startsWith('/admin') || req.path.startsWith('/api/v1/admin')) return next();
        const now = Date.now();
        if (now - maintenanceCache.checkedAt > 30000) {
            const r = await query("SELECT value FROM settings WHERE key = 'maintenance_mode'").catch(() => ({ rows: [] }));
            maintenanceCache = {
                value: String(r.rows[0]?.value || 'false').toLowerCase() === 'true',
                checkedAt: now
            };
        }
        if (!maintenanceCache.value) return next();
        if (req.path.startsWith('/api/')) {
            return res.status(503).json({ error: 'Sistem bakÄ±m modunda. LÃ¼tfen daha sonra tekrar deneyin.' });
        }
        return res.status(503).send('Sistem bakÄ±m modunda. LÃ¼tfen daha sonra tekrar deneyin.');
    } catch (err) {
        return next();
    }
});

const publicDir = path.join(__dirname, 'public');

app.get('/', (req, res) => {
    res.sendFile(path.join(publicDir, 'index.html'));
});

app.use(express.static(publicDir));

app.use('/api/v1/auth', require('./routes/v2/auth'));
app.use('/api/v1/subscription', require('./routes/v2/subscription'));
app.use('/api/v1/study', require('./routes/v2/study'));
app.use('/api/v1/admin', require('./routes/v2/admin'));
app.use('/api', require('./routes/v2/compat'));

app.get('/admin.html', (req, res) => {
    res.redirect(301, '/admin');
});

app.use('/admin', (req, res, next) => {
    if (req.path.includes('.')) return next();
    res.sendFile(path.join(publicDir, 'admin', 'index.html'));
});

app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api') && !req.path.startsWith('/admin')) {
        return res.sendFile(path.join(publicDir, 'index.html'));
    }
    return next();
});

app.use((err, req, res, next) => {
    console.error('Error:', err.message);
    res.status(500).json({ error: 'Sunucu hatasÄ±.' });
});

async function start() {
    try {
        await migrateV2();
        const { startSubscriptionCron } = require('./cron/subscription');
        startSubscriptionCron();
        app.listen(PORT, () => {
            console.log(`\nAÃ§Ä±k ve Uzaktan Akademi V2`);
            console.log(`   http://localhost:${PORT}\n`);
        });
    } catch (e) {
        console.error('BaÅŸlatma hatasÄ±:', e);
        process.exit(1);
    }
}

start();

