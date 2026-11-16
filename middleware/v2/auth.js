const jwt = require('jsonwebtoken');
const { config } = require('../../config');

const JWT_SECRET = config.jwtSecret;
const JWT_REFRESH_SECRET = config.jwtRefreshSecret;

function authMiddleware(req, res, next) {
    const authHeader = req.headers['authorization'];
    const headerToken = authHeader && authHeader.split(' ')[1];
    const token = headerToken;

    if (!token) return res.status(401).json({ error: 'Erişim reddedildi. Token bulunamadı.' });

    jwt.verify(token, JWT_SECRET, (err, user) => {
        if (err || user?.type === 'admin_2fa' || !user?.id) return res.status(403).json({ error: 'Geçersiz token.' });
        req.user = user;
        next();
    });
}

function adminMiddleware(req, res, next) {
    if (req.user && req.user.role === 'admin') {
        next();
    } else {
        res.status(403).json({ error: 'Yetkisiz erişim. Sadece admin görüntüleyebilir.' });
    }
}

module.exports = {
    authMiddleware,
    adminMiddleware,
    JWT_SECRET,
    JWT_REFRESH_SECRET
};
