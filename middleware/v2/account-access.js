const jwt = require('jsonwebtoken');
const { query } = require('../../db-v2');
const { JWT_SECRET } = require('./auth');

function suspendedAccount(res) {
    return res.status(403).json({
        code: 'ACCOUNT_SUSPENDED',
        error: 'Hesabınız askıya alınmıştır.'
    });
}

async function checkAccountAccess(req, res, next) {
    const statusCheck = req.path === '/account/status' && req.method === 'GET';
    if (statusCheck) res.set('Cache-Control', 'no-store');
    const header = req.get('authorization') || '';
    // Accept the same token formats as both generations of API routes.
    const tokens = new Set([header.replace('Bearer ', ''), header.split(' ')[1]]);
    let user;
    for (const token of tokens) {
        if (!token) continue;
        try {
            user = jwt.verify(token, JWT_SECRET);
            if (user?.id) break;
        } catch {}
    }
    if (user?.type === 'admin_2fa') return res.status(401).json({ error: 'İki adımlı doğrulamayı tamamlayın.' });
    if (!user?.id) {
        if (statusCheck) return res.status(401).json({ error: 'Oturum süresi doldu.' });
        return next();
    }

    try {
        const result = await query('SELECT is_active, role, admin_two_factor_enabled FROM users WHERE id = $1', [user.id]);
        const account = result.rows[0];
        if (!account) return res.status(401).json({ error: 'Hesap bulunamadı.' });
        if (!account.is_active) return suspendedAccount(res);
        if (user.role !== account.role || (account.role === 'admin' && account.admin_two_factor_enabled && user.admin_mfa !== true)) {
            return res.status(401).json({ error: 'Oturumunuzu yeniden açın.' });
        }
        req.accountSession = user;
        if (statusCheck) return res.json({ active: true });
        return next();
    } catch (error) {
        return next(error);
    }
}

module.exports = { checkAccountAccess, suspendedAccount };
