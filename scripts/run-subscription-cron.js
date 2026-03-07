const { validateRuntimeConfig } = require('../config');
const { startSubscriptionCron } = require('../cron/subscription');
const { closePool } = require('../db-v2');

async function main() {
    validateRuntimeConfig();
    startSubscriptionCron();
    console.log('Subscription cron worker started.');
}

async function shutdown(signal) {
    console.log(`${signal} received, shutting down cron worker...`);
    await closePool().catch(() => { });
    process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

main().catch(async (err) => {
    console.error('Subscription cron worker failed to start:', err);
    await closePool().catch(() => { });
    process.exit(1);
});
