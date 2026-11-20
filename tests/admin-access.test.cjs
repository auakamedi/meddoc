const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const express = require('express');
const { once } = require('node:events');
const db = require('../db-v2');
const mail = require('../services/email');
const { config } = require('../config');

test('admin gate allows changing networks and keeps code and device protection', async () => {
    const original = { baseUrl: config.baseUrl, jwtSecret: config.jwtSecret };
    const names = ['ADMIN_ACCESS_ENABLED', 'ADMIN_ENTRY_CODE_HASH', 'ADMIN_DEVICE_CODE_HASH', 'ADMIN_IP_ALLOWLIST'];
    const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
    const hash = value => {
        const salt = crypto.randomBytes(16).toString('hex');
        return salt + ':' + crypto.scryptSync(value, salt, 64).toString('hex');
    };
    process.env.ADMIN_ACCESS_ENABLED = 'true';
    process.env.ADMIN_ENTRY_CODE_HASH = hash('11111111111');
    process.env.ADMIN_DEVICE_CODE_HASH = hash('22222222222');
    process.env.ADMIN_IP_ALLOWLIST = '127.0.0.1';
    config.jwtSecret = 'gate-test-secret';
    const blocks = new Set();
    const devices = new Map();
    const user = { id: '00000000-0000-4000-8000-000000000001', role: 'admin', is_active: true, password_hash: 'first-password' };
    const query = mock.method(db, 'query', async (sql, args = []) => {
        if (sql.startsWith('CREATE TABLE')) return { rowCount: 0 };
        if (sql.startsWith('SELECT 1 FROM admin_access_blocks')) return { rowCount: Number(blocks.has(args[0])) };
        if (sql.startsWith('INSERT INTO admin_access_blocks')) { blocks.add(args[0]); return { rowCount: 1 }; }
        if (sql.startsWith('SELECT id,')) return { rows: [user] };
        if (sql.startsWith('SELECT 1 FROM admin_access_devices')) {
            const row = devices.get(args[0]);
            return { rowCount: Number(Boolean(row && row.every((value, i) => value === args[i + 1]))) };
        }
        if (sql.startsWith('DELETE FROM admin_access_devices')) return { rowCount: 0 };
        if (sql.startsWith('INSERT INTO admin_access_devices')) { devices.set(args[0], args.slice(1)); return { rowCount: 1 }; }
        throw Error('Unexpected test query');
    });
    let delivered;
    let updatedPassword;
    let mailFails = false;
    const transactions = [];
    const mailConfig = mock.method(mail, 'hasMailConfig', () => true);
    const delivery = mock.method(mail, 'sendPasswordResetEmail', async payload => {
        if (mailFails) throw Error('SMTP fixture failure');
        delivered = payload;
    });
    const connect = mock.method(db.pool, 'connect', async () => ({
        query: async (sql, args) => {
            if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) { transactions.push(sql); return {}; }
            if (sql.startsWith('SELECT 1 FROM admin_audit_logs')) return { rowCount: 0 };
            if (sql.startsWith('UPDATE users')) updatedPassword = args[1];
            return { rowCount: 1 };
        },
        release() {}
    }));
    let server;
    try {
        const access = require('../services/admin-access');
        await access.initializeAdminAccess();
        const app = express();
        app.use(express.json());
        app.use('/admin', access.handleAdminPage, (_req, res) => res.send('admin-login'));
        app.use('/api/admin-access/device', (req, _res, next) => { req.user = user; next(); }, access.deviceStatus);
        app.use('/api/v1/admin', (req, _res, next) => { req.accountSession = user; next(); }, access.requireAdminDevice, (_req, res) => res.json({ permitted: true }));
        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        config.baseUrl = 'http://127.0.0.1:' + server.address().port;
        let browser = '';
        const request = async (path, options = {}) => { const response = await fetch(config.baseUrl + path, {
            ...options,
            headers: { 'User-Agent': 'trusted-fixture', Origin: config.baseUrl, 'Content-Type': 'application/json', ...options.headers, Cookie: [browser, options.headers?.Cookie].filter(Boolean).join('; ') }
        });
        const issued = response.headers.getSetCookie().find(value => value.startsWith('__Host-meddoc_admin_browser='));
        if (issued) browser = issued.split(';')[0];
        return response; };
        assert.match(await (await request('/admin/')).text(), /Güvenli yönetim erişimi/);
        assert.equal((await request('/admin/assets/app.js')).status, 403);
        const unlocked = await request('/admin/access', { method: 'POST', body: JSON.stringify({ code: '11111111111' }) });
        assert.equal(unlocked.status, 200);
        assert.match(unlocked.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Strict/);
        const gate = unlocked.headers.get('set-cookie').split(';')[0];
        assert.equal(await (await request('/admin/', { headers: { Cookie: gate } })).text(), 'admin-login');
        assert.equal((await request('/api/v1/admin/users', { headers: { Cookie: gate } })).status, 403);
        const verified = await request('/api/admin-access/device', { method: 'POST', headers: { Cookie: gate }, body: JSON.stringify({ code: '22222222222' }) });
        assert.equal(verified.status, 200);
        const cookies = gate + '; ' + verified.headers.get('set-cookie').split(';')[0];
        assert.deepEqual(await (await request('/api/admin-access/device', { headers: { Cookie: cookies } })).json(), { trusted: true });
        assert.equal((await request('/api/v1/admin/users', { headers: { Cookie: cookies } })).status, 200);
        user.password_hash = 'changed-password';
        assert.equal((await request('/api/v1/admin/users', { headers: { Cookie: cookies } })).status, 403);
        assert.equal((await request('/admin/', { headers: { Cookie: gate, 'User-Agent': 'different-browser' } })).headers.get('content-type').includes('html'), true);
        const badDevice = await request('/api/admin-access/device', { method: 'POST', headers: { Cookie: gate }, body: JSON.stringify({ code: '33333333333' }) });
        assert.equal(badDevice.status, 403);
        assert.equal(blocks.size, 1);
        assert.equal([...blocks][0].startsWith('browser:'), true);
        assert.equal((await request('/admin/', { headers: { Cookie: gate } })).status, 403);
        const blockedBrowser = browser;
        browser = '';
        assert.equal((await request('/admin/', { headers: { Cookie: gate } })).status, 200);
        browser = blockedBrowser;
        assert.equal((await request('/admin/', { headers: { Cookie: gate } })).status, 403);
        blocks.clear();
        await request('/admin/access', { method: 'POST', body: JSON.stringify({ code: '33333333333' }) });
        assert.equal(blocks.size, 1);
        blocks.clear();
        process.env.ADMIN_IP_ALLOWLIST = '203.0.113.5';
        assert.equal((await request('/admin/', { headers: { Cookie: gate, 'X-Forwarded-For': '203.0.113.5' } })).status, 200);
        assert.equal(await (await request('/admin/', { headers: { Cookie: gate } })).text(), 'admin-login');
        const recovery = { json(body) { this.body = body; } };
        assert.equal(await access.recoverAdmin({ ip: '127.0.0.1' }, recovery, { ...user, email: 'admin@example.test' }, '11111111111'), true);
        assert.equal(recovery.body.recovery_sent, true);
        assert.equal(recovery.body.token, undefined);
        assert.equal(delivered.to, 'admin@example.test');
        assert.equal(await bcrypt.compare(delivered.temporaryPassword, updatedPassword), true);
        assert.deepEqual(transactions, ['BEGIN', 'COMMIT']);
        mailFails = true;
        await assert.rejects(access.recoverAdmin({ ip: '127.0.0.1' }, recovery, { ...user, email: 'admin@example.test' }, '22222222222'));
        assert.equal(transactions.at(-1), 'ROLLBACK');
    } finally {
        server?.closeAllConnections();
        await new Promise(resolve => server ? server.close(resolve) : resolve());
        query.mock.restore();
        mailConfig.mock.restore();
        delivery.mock.restore();
        connect.mock.restore();
        Object.assign(config, original);
        for (const name of names) {
            if (previous[name] === undefined) delete process.env[name];
            else process.env[name] = previous[name];
        }
    }
});
