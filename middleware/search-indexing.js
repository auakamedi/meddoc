const privatePaths = /^\/(?:api|admin(?:\.html)?|profil|profile|profilim|ayarlar|settings|hesabim|account|dashboard|favorites|favoriler|notlarim|notes|checkout|odeme|payment|subscription|abonelik|reset-password|sifre-sifirla|verify-email|logout)(?:\/|$)/i;
const technicalFiles = /^\/(?:healthz|readyz|offline(?:\.html)?|iyzico-checkout\.html|privacy-policy(?:\.html)?|refund-policy(?:\.html)?|distance-selling(?:\.html)?|manifest\.json|service-worker\.js|llms\.txt|ai-catalog\.json|\.well-known\/(?:ai-catalog\.json|ard\.json))\/?$/i;

module.exports = function searchIndexing(req, res, next) {
    let pathname;
    try { pathname = require('node:path').posix.normalize(decodeURIComponent(req.path).replace(/\\/g, '/')); }
    catch { pathname = req.path; }
    const sensitiveQuery = new URL(req.originalUrl || req.path, 'http://localhost').searchParams;
    const hasPrivateState = ['paymentOrder', 'token', 'checkoutToken', 'reset_token'].some(key => sensitiveQuery.has(key));
    if (privatePaths.test(pathname) || technicalFiles.test(pathname) || hasPrivateState) {
        res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    }
    next();
};
