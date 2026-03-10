const axios = require('axios');

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function createScraperHttpClient(options = {}) {
    const timeout = options.timeoutMs || 30000;
    const retries = options.retries ?? 2;
    const retryDelayMs = options.retryDelayMs ?? 1000;

    const client = axios.create({
        timeout,
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8'
        },
        maxRedirects: 5
    });

    async function fetchHtml(url) {
        let lastError = null;

        for (let attempt = 0; attempt <= retries; attempt += 1) {
            try {
                const response = await client.get(url);
                return response.data;
            } catch (error) {
                lastError = error;
                if (attempt === retries) break;
                await sleep(retryDelayMs * (attempt + 1));
            }
        }

        throw lastError;
    }

    return {
        client,
        fetchHtml
    };
}

module.exports = {
    createScraperHttpClient,
    sleep
};
