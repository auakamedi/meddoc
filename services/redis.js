const { createClient } = require('redis');
const { config } = require('../config');

const client = createClient({
    url: config.redisUrl
});

client.on('error', (err) => console.error('Redis Client Error', err));
client.on('connect', () => console.log('Redis Client Connected'));

(async () => {
    try {
        await client.connect();
    } catch (err) {
        console.error('Failed to connect to Redis on startup:', err);
    }
})();

module.exports = client;
