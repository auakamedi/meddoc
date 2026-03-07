const { validateRuntimeConfig } = require('../config');
const { migrateV2, closePool } = require('../db-v2');

async function main() {
    try {
        validateRuntimeConfig();
        await migrateV2();
        console.log('Migration completed.');
    } catch (err) {
        console.error('Migration command failed:', err);
        process.exitCode = 1;
    } finally {
        await closePool().catch(() => { });
    }
}

main();
