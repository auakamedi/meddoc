require('dotenv').config();
const express = require('express');
const path = require('path');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const compression = require('compression');
const { migrateV2, query, closePool } = require('./db-v2');
const { config, validateRuntimeConfig } = require('./config');
const adminAccess = require('./services/admin-access');
const { authMiddleware } = require('./middleware/v2/auth');

const app = express();
const PORT = config.port;
app.disable('x-powered-by');
app.use(require('./middleware/search-indexing'));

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

const payment = require('./routes/v2/payment');
app.use('/api/payment/iyzico', payment.notifications);
app.use(cors(corsOptions));

function isHttpsRequest(req) {
    return req.secure || req.headers['x-forwarded-proto'] === 'https';
}

function sameOriginMatchesRequest(req, candidate) {
    try {
        const url = new URL(candidate);
        const requestProtocol = isHttpsRequest(req) ? 'https:' : 'http:';
        return url.protocol === requestProtocol && url.host === req.get('host');
    } catch {
        return false;
    }
}

// Enable gzip compression for better PageSpeed
app.use(compression());

app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            baseUri: ["'self'"],
            objectSrc: ["'none'"],
            frameAncestors: ["'none'"],
            formAction: ["'self'", "https://*.iyzipay.com"],
            scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://www.googletagmanager.com', 'https://*.iyzipay.com'],
            scriptSrcAttr: ["'unsafe-inline'"],
            styleSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://fonts.googleapis.com', 'https://*.iyzipay.com'],
            fontSrc: ["'self'", 'https://cdn.jsdelivr.net', 'https://fonts.gstatic.com'],
            imgSrc: ["'self'", 'data:', 'https:'],
            connectSrc: ["'self'", 'https://*.google-analytics.com', 'https://analytics.google.com', 'https://*.analytics.google.com', 'https://*.googletagmanager.com', 'https://*.iyzipay.com'],
            frameSrc: ["'self'", "https://*.iyzipay.com"],
            manifestSrc: ["'self'"],
            workerSrc: ["'self'", 'blob:'],
            upgradeInsecureRequests: config.isProduction ? [] : undefined
        }
    },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: 'same-origin' },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    hsts: config.isProduction ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
}));

// The iyzico checkout document is embedded by the same-origin Premium modal.
// Helmet's site-wide frame-ancestors 'none' must not block that one document.
app.use((req, res, next) => {
    if (req.path === '/iyzico-checkout.html') {
        res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'unsafe-inline' https://*.iyzipay.com; worker-src blob:; style-src 'unsafe-inline' https://*.iyzipay.com; font-src https://cdn.iyzipay.com; img-src data: https:; connect-src https://*.iyzipay.com; frame-src https:; form-action https:; frame-ancestors 'self'; base-uri 'none'");
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
    }
    next();
});

app.use((req, res, next) => {
    res.setHeader('Permissions-Policy', 'accelerometer=(), autoplay=(), camera=(), geolocation=(), gyroscope=(), microphone=(), payment=(), usb=()');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('Origin-Agent-Cluster', '?1');
    if (req.path.toLowerCase().startsWith('/admin') || req.path.toLowerCase().startsWith('/api/v1/admin')) {
        res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
        res.setHeader('Cache-Control', 'no-store');
    }
    if (/^\/api\//i.test(req.path)) {
        res.setHeader('Cache-Control', 'no-store');
    }
    next();
});

app.use((req, res, next) => {
    if (['TRACE', 'TRACK', 'CONNECT'].includes(req.method)) {
        return res.status(405).json({ error: 'Method not allowed.' });
    }
    next();
});

app.use((req, res, next) => {
    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
    if (!isMutation || !req.path.toLowerCase().startsWith('/api/')) {
        return next();
    }

    const origin = req.headers.origin;
    const referer = req.headers.referer;
    if (origin && !sameOriginMatchesRequest(req, origin)) {
        return res.status(403).json({ error: 'Cross-origin mutation blocked.' });
    }
    if (referer && !sameOriginMatchesRequest(req, referer)) {
        return res.status(403).json({ error: 'Cross-site referer blocked.' });
    }

    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    const contentLength = String(req.headers['content-length'] || '').trim();
    const hasRequestBody = contentLength !== '' && contentLength !== '0';
    if (req.method !== 'DELETE' && hasRequestBody && !contentType.includes('application/json')) {
        return res.status(415).json({ error: 'Unsupported content type.' });
    }
    return next();
});

const authLoginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 8,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Cok fazla giris denemesi.' }
});
const authRegisterLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Cok fazla kayit denemesi.' }
});
const authRefreshLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Cok fazla token yenileme istegi.' }
});

app.use((req, res, next) => {
    if (/^\/api\/(?:login(?:\/verify-2fa)?|forgot-password|v1\/auth\/(?:login|admin\/forgot-password))\/?$/i.test(req.path) || req.path.startsWith('/api/auth/')) {
        return authLoginLimiter(req, res, next);
    }
    if (req.path === '/api/register' || req.path === '/api/v1/auth/register') {
        return authRegisterLimiter(req, res, next);
    }
    if (req.path === '/api/v1/auth/refresh') {
        return authRefreshLimiter(req, res, next);
    }
    return next();
});

app.use('/api/', rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 200,
    skip: (req) => /^\/v1\/admin(?:\/|$)/i.test(req.path),
    message: { error: 'ï¿½ok fazla istek. Lï¿½tfen bekleyin.' }
}));

app.use((req, res, next) => {
    let decoded;
    try { decoded = path.posix.normalize(decodeURIComponent(req.path).replace(/\\/g, '/')); }
    catch { return res.sendStatus(400); }
    if (/^\/admin(?:\/|$)/i.test(decoded) && decoded !== req.path) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return res.sendStatus(403);
        return res.redirect(308, decoded);
    }
    next();
});
app.use('/admin', express.json({ limit: '1kb' }), rateLimit({ windowMs: 60000, limit: 120 }), adminAccess.handleAdminPage);
app.use(['/api/v1/admin', '/api/admin-access'], adminAccess.preflightAdminApi);
app.use('/api/v1/admin', rateLimit({ windowMs: 60000, limit: 300, standardHeaders: true, legacyHeaders: false }));
app.use('/api/v1/admin/branding/upload', rateLimit({ windowMs: 60000, limit: 12 }), express.json({ limit: '3mb' }));
app.use('/api', express.json({ limit: '128kb' }));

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
        if (req.path.toLowerCase().startsWith('/admin') || req.path.toLowerCase().startsWith('/api/v1/admin')) return next();
        const now = Date.now();
        if (now - maintenanceCache.checkedAt > 30000) {
            const r = await query("SELECT value FROM settings WHERE key = 'maintenance_mode'").catch(() => ({ rows: [] }));
            maintenanceCache = {
                value: String(r.rows[0]?.value || 'false').toLowerCase() === 'true',
                checkedAt: now
            };
        }
        if (!maintenanceCache.value) return next();
        if (req.path.toLowerCase().startsWith('/api/')) {
            return res.status(503).json({ error: 'Sistem bakÄ±m modunda. LÃ¼tfen daha sonra tekrar deneyin.' });
        }
        return res.status(503).send('Sistem bakÄ±m modunda. LÃ¼tfen daha sonra tekrar deneyin.');
    } catch (err) {
        return next();
    }
});

const publicDir = path.join(__dirname, 'public');

async function redirectBrandingIcon(req, res, { key = 'site_favicon_url', fallbackPath = null } = {}) {
    try {
        const result = await query('SELECT value FROM settings WHERE key = $1 LIMIT 1', [key]).catch(() => ({ rows: [] }));
        const iconUrl = String(result.rows[0]?.value || '').trim();
        if (iconUrl) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            return res.redirect(302, iconUrl);
        }
    } catch {
        // fall through to fallback
    }

    if (fallbackPath) {
        return res.sendFile(path.join(publicDir, fallbackPath));
    }
    return res.status(204).end();
}

// Configure caching for assets to bump PageSpeed ratings
const cacheControlConfig = {
    maxAge: '86400000', // 1 day
    setHeaders: function (res, filePath) {
        if (filePath.includes(path.join('public', 'admin') + path.sep) || filePath.endsWith('.html') || ['service-worker.js', 'manifest.json'].includes(path.basename(filePath))) {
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

app.use((req, res, next) => {
    res.setHeader('Link', '</.well-known/ard.json>; rel="ard", </.well-known/ai-catalog.json>; rel="ai-catalog"');
    next();
});

app.get('/', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(publicDir, 'index.html'));
});

app.get('/favicon.ico', (req, res) => redirectBrandingIcon(req, res, { fallbackPath: 'icons/icon-192x192.png' }));
app.get('/apple-touch-icon.png', (req, res) => redirectBrandingIcon(req, res));
app.get('/admin.html', (req, res) => {
    res.redirect(301, '/admin');
});

// Publish actual discovery documents instead of letting the page fallback serve HTML.
app.get('/llms.txt', (req, res) => {
    res.type('text/plain').setHeader('Cache-Control', 'public, max-age=300');
    res.sendFile(path.join(publicDir, 'llms.txt'));
});

app.get(['/ai-catalog.json', '/.well-known/ai-catalog.json', '/.well-known/ard.json'], (req, res) => {
    res.type('application/json').setHeader('Cache-Control', 'public, max-age=300');
    res.sendFile(path.join(publicDir, 'ai-catalog.json'));
});

app.get('/gecme-notu', (req, res) => res.sendFile(path.join(publicDir, 'grade-calculator.html')));
app.get('/grade-calculator.html', (req,res) => res.redirect(301,'/gecme-notu'));
app.use('/arsiv', rateLimit({ windowMs: 60_000, limit: 90, standardHeaders: true, legacyHeaders: false }));
app.use(require('./routes/archive'));
app.use((req, res, next) => {
    let staticPath;
    try { staticPath = path.posix.normalize(decodeURIComponent(req.path).replace(/\\/g, '/')); }
    catch { return res.sendStatus(400); }
    if (/\.map$/i.test(staticPath) || (/^\/uploads\//i.test(staticPath) && !/\.(?:png|jpe?g|webp|ico)$/i.test(staticPath))) return res.sendStatus(404);
    next();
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

app.use('/api', require('./middleware/v2/account-access').checkAccountAccess);
app.use('/api/v1/admin', adminAccess.requireAdminDevice);
app.get('/api/admin-access/device', authMiddleware, adminAccess.deviceStatus);
app.post('/api/admin-access/device', authMiddleware, adminAccess.deviceStatus);

app.use(['/api/quiz', '/api/v1/study'], rateLimit({
    windowMs: 60_000, limit: 75, standardHeaders: true, legacyHeaders: false,
    skip: req => !req.accountSession,
    keyGenerator: req => req.accountSession.id
}));

app.use(['/api/quiz/exam', '/api/quiz/questions', '/api/quiz/camp', '/api/quiz/review-queue'], rateLimit({
    windowMs: 60_000, limit: 12, standardHeaders: true, legacyHeaders: false,
    skip: req => !req.accountSession,
    keyGenerator: req => req.accountSession.id
}));

app.use('/api/profile', require('./routes/v2/profile'));
app.use('/api/v1/auth', require('./routes/v2/auth'));
app.use('/api/v1/subscription', require('./routes/v2/subscription'));
app.use('/api/v1/study', require('./routes/v2/study'));
app.use('/api/v1/admin', require('./routes/v2/admin'));
app.use('/api/payment/iyzico', payment.router);
app.use('/api', require('./routes/v2/compat'));

app.use('/admin', (req, res, next) => {
    if (req.path.includes('.')) return next();
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(publicDir, 'admin', 'index.html'));
});

// Clean URLs for policy pages
app.get('/refund-policy', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(publicDir, 'refund-policy.html'));
});
app.get('/privacy-policy', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(publicDir, 'privacy-policy.html'));
});

app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api') && !req.path.toLowerCase().startsWith('/admin')) {
        if (path.extname(req.path) || req.path.startsWith('/.well-known/')) {
            return res.status(404).type('text/plain').send('Kaynak bulunamadı.');
        }
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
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
        validateRuntimeConfig();

        if (config.autoMigrate) {
            await migrateV2();
        }

        await adminAccess.initializeAdminAccess();

        const server = app.listen(PORT, () => {
            console.log(`\nAÃ§Ä±k ve Uzaktan Akademi V2`);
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
        console.error('BaÅŸlatma hatasÄ±:', e);
        process.exit(1);
    }
}

start();


