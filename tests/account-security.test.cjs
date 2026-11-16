const assert = require('node:assert/strict');
const { test, mock } = require('node:test');
const jwt = require('jsonwebtoken');

test('admin challenges and pre-MFA sessions cannot authorize API requests', async () => {
    const db = require('../db-v2');
    const { config } = require('../config');
    const original = config.jwtSecret;
    config.jwtSecret = 'test-only-admin-session-key';
    const query = mock.method(db, 'query', async () => ({
        rows: [{ is_active: true, role: 'admin', admin_two_factor_enabled: true }]
    }));
    try {
        const { checkAccountAccess } = require('../middleware/v2/account-access');
        const { createAdminTwoFactorChallenge, verifyAdminTwoFactorChallenge } = require('../services/admin-security');
        const claims = { id: 'admin-fixture', role: 'admin' };
        const challenge = createAdminTwoFactorChallenge(claims);
        assert.equal(verifyAdminTwoFactorChallenge(challenge).id, claims.id);
        assert.throws(() => jwt.verify(challenge, config.jwtSecret));

        const request = async token => {
            const res = { status(code) { this.statusCode = code; return this; }, json() {} };
            await checkAccountAccess({ path: '/v1/admin/users', method: 'GET', get: () => 'Bearer ' + token },
                res, () => { res.allowed = true; });
            return res;
        };
        const legacyChallenge = jwt.sign({ ...claims, type: 'admin_2fa' }, config.jwtSecret);
        assert.equal((await request(legacyChallenge)).statusCode, 401);
        assert.equal((await request(jwt.sign(claims, config.jwtSecret))).statusCode, 401);
        assert.equal((await request(jwt.sign({ ...claims, admin_mfa: true }, config.jwtSecret))).allowed, true);
    } finally {
        query.mock.restore();
        config.jwtSecret = original;
    }
});
