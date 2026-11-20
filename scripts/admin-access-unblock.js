const net = require('node:net');
const { query, closePool } = require('../db-v2');

async function main() {
    const ip = process.argv[2];
    if (!net.isIP(ip || '')) throw Error('Geçerli bir IP adresi girin.');
    await query('DELETE FROM admin_access_blocks WHERE ip=$1', [ip]);
    await query('DELETE FROM admin_access_failures WHERE ip=$1', [ip]);
    console.log('Belirtilen IP için yönetim engeli kaldırıldı.');
}

main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(closePool);
