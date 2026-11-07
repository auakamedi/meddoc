const axios = require('axios');

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function createScraperHttpClient(options = {}) {
    const timeout = options.timeoutMs || 30000;
    const retries = options.retries ?? 2;
    const retryDelayMs = options.retryDelayMs ?? 1000;
    const minDelayMs = options.minDelayMs ?? 1200;
    let lastRequestAt = 0;

    const client = axios.create({
        timeout,
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8'
        },
        maxRedirects: 5
    });

    async function fetch(url, config = {}) {
        let lastError = null;

        for (let attempt = 0; attempt <= retries; attempt += 1) {
            try {
                const now = Date.now();
                const waitMs = Math.max(0, lastRequestAt + minDelayMs - now);
                if (waitMs > 0) await sleep(waitMs);

                const response = await client.get(url, config);
                lastRequestAt = Date.now();
                return response;
            } catch (error) {
                lastError = error;
                if (attempt === retries) break;

                const status = Number(error?.response?.status || 0);
                const retryAfterHeader = error?.response?.headers?.['retry-after'];
                const retryAfterSeconds = Number.parseInt(retryAfterHeader, 10);
                const backoffMs = status === 429
                    ? (Number.isFinite(retryAfterSeconds) ? retryAfterSeconds * 1000 : retryDelayMs * 8 * (attempt + 1))
                    : retryDelayMs * (attempt + 1);

                await sleep(backoffMs);
            }
        }

        throw lastError;
    }

    async function fetchHtml(url, config = {}) {
        const response = await fetch(url, config);
        return response.data;
    }

    async function fetchJson(url, config = {}) {
        const response = await fetch(url, {
            ...config,
            headers: {
                Accept: 'application/json, text/plain;q=0.9, */*;q=0.8',
                ...(config.headers || {})
            }
        });
        return response.data;
    }

    return {
        client,
        fetch,
        fetchHtml,
        fetchJson
    };
}

module.exports = {
    createScraperHttpClient,
    sleep
};
