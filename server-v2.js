require('dotenv').config();
const express = require('express');
const path = require('path');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const compression = require('compression');
const { migrateV2, query, closePool } = require('./db-v2');
const { config, validateRuntimeConfig } = require('./config');

const app = express();
const PORT = config.port;

if (config.trustProxy) {
    app.set('trust proxy', 1);
}

const corsOptions = config.allowedOrigins.length === 0
    ? { origin: true }
    : {
        origin(origin, callback) {
            if (!origin || config.allowedOrigins.includes(origin)) {
                return callback(null, true);
            }
            return callback(new Error('Origin not allowed by CORS'));
        }
    };

app.use(cors(corsOptions));

// Enable gzip compression for better PageSpeed
app.use(compression());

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

app.use('/api/', rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 200,
    skip: (req) => req.path.startsWith('/v1/admin'),
    message: { error: '�ok fazla istek. L�tfen bekleyin.' }
}));
app.use('/api/auth/', rateLimit({ windowMs: 15 * 60 * 1000, max: 15, message: { error: '�ok fazla giri� denemesi.' } }));
app.use('/api/register', rateLimit({ windowMs: 15 * 60 * 1000, max: 10, message: { error: '�ok fazla kay�t denemesi.' } }));

app.get('/healthz', (req, res) => {
    res.status(200).json({ status: 'ok' });
});

app.get('/readyz', async (req, res) => {
    try {
        await query('SELECT 1');
        res.status(200).json({ status: 'ready' });
    } catch (err) {
        res.status(503).json({ status: 'degraded', error: 'database_unreachable' });
    }
});

let maintenanceCache = { value: false, checkedAt: 0 };
app.use(async (req, res, next) => {
    try {
        if (req.path === '/healthz' || req.path === '/readyz') return next();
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
            return res.status(503).json({ error: 'Sistem bakım modunda. Lütfen daha sonra tekrar deneyin.' });
        }
        return res.status(503).send('Sistem bakım modunda. Lütfen daha sonra tekrar deneyin.');
    } catch (err) {
        return next();
    }
});

const publicDir = path.join(__dirname, 'public');

// Configure caching for assets to bump PageSpeed ratings
const cacheControlConfig = {
    maxAge: '86400000', // 1 day
    setHeaders: function (res, filePath) {
        if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        } else if (
            filePath.endsWith('.css')
            || filePath.endsWith('.js')
            || filePath.endsWith('.woff2')
            || filePath.endsWith('.ttf')
            || filePath.endsWith('.png')
            || filePath.endsWith('.jpg')
            || filePath.endsWith('.jpeg')
        ) {
            res.setHeader('Cache-Control', 'public, max-age=31536000');
        } else {
            res.setHeader('Cache-Control', 'public, max-age=86400'); // 1 day for HTML and others
        }
    }
};

app.get('/', (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600'); // 1 hour for index.html as it changes sometimes
    res.sendFile(path.join(publicDir, 'index.html'));
});

app.use(express.static(publicDir, cacheControlConfig));

app.get('/api/public/stats', async (req, res) => {
    try {
        const [u, q, e] = await Promise.all([
            query('SELECT COUNT(*)::int AS count FROM users'),
            query('SELECT COUNT(*)::int AS count FROM questions'),
            query('SELECT COUNT(*)::int AS count FROM exams')
        ]);
        res.json({
            users: u.rows[0].count,
            questions: q.rows[0].count,
            exams: e.rows[0].count
        });
    } catch (err) {
        res.json({ users: 500, questions: 10000, exams: 50 });
    }
});

app.use('/api/v1/auth', require('./routes/v2/auth'));
app.use('/api/v1/subscription', require('./routes/v2/subscription'));
app.use('/api/v1/study', require('./routes/v2/study'));
app.use('/api/v1/admin', require('./routes/v2/admin'));
app.use('/api', require('./routes/v2/compat'));

app.use('/admin', (req, res, next) => {
    if (req.path.includes('.')) return next();
    res.sendFile(path.join(publicDir, 'admin', 'index.html'));
});

// Clean URLs for policy pages
app.get('/refund-policy', (req, res) => {
    res.sendFile(path.join(publicDir, 'refund-policy.html'));
});
app.get('/privacy-policy', (req, res) => {
    res.sendFile(path.join(publicDir, 'privacy-policy.html'));
});

app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api') && !req.path.startsWith('/admin')) {
        return res.sendFile(path.join(publicDir, 'index.html'));
    }
    return next();
});

app.use((err, req, res, next) => {
    console.error('Error:', err.message);
    res.status(500).json({ error: 'Sunucu hatası.' });
});

async function start() {
    try {
        validateRuntimeConfig();

        if (config.autoMigrate) {
            await migrateV2();
        }

        const server = app.listen(PORT, () => {
            console.log(`\nAçık ve Uzaktan Akademi V2`);
            console.log(`   http://localhost:${PORT}\n`);
        });

        if (config.runSubscriptionCron) {
            const { startSubscriptionCron } = require('./cron/subscription');
            startSubscriptionCron();
        }

        const shutdown = async (signal) => {
            console.log(`${signal} received, shutting down...`);
            server.close(async () => {
                await closePool().catch(() => { });
                process.exit(0);
            });
        };

        process.on('SIGINT', () => shutdown('SIGINT'));
        process.on('SIGTERM', () => shutdown('SIGTERM'));
    } catch (e) {
        console.error('Başlatma hatası:', e);
        process.exit(1);
    }
}

start();

