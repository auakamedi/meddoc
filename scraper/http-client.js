const axios = require('axios');
const { isBrowserCheck } = require('./source-evidence');

function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(Object.assign(new Error('Tarama duraklatıldı.'), { code: 'SCRAPER_CANCELLED' }));
        const done = () => { signal?.removeEventListener('abort', cancel); resolve(); };
        const timer = setTimeout(done, ms);
        const cancel = () => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); reject(Object.assign(new Error('Tarama duraklatıldı.'), { code: 'SCRAPER_CANCELLED' })); };
        signal?.addEventListener('abort', cancel, { once: true });
    });
}

function createScraperHttpClient(options = {}) {
    const timeout = options.timeoutMs || 30000;
    const retries = options.retries ?? 2;
    const retryDelayMs = options.retryDelayMs ?? 1000;
    const minDelayMs = options.minDelayMs ?? 1200;
    let lastRequestAt = 0;
    let serial = Promise.resolve();
    const allowedHosts = options.allowedHosts || null;
    function validateHost(url) {
        if (allowedHosts && !allowedHosts.includes(new URL(url).hostname)) {
            const error = new Error('Tarama kapsamı dışındaki bağlantı engellendi.');
            error.code = 'SOURCE_OUT_OF_SCOPE';
            throw error;
        }
    }

    const client = axios.create({
        timeout,
        headers: {
            'User-Agent': 'MeddocCatalogSync/2.0 (+https://xn--akveuzaktan-m9a67g.com)',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8'
        },
        maxRedirects: 5,
        maxContentLength: 12 * 1024 * 1024,
        beforeRedirect: (request) => validateHost(`${request.protocol}//${request.hostname}${request.path}`)
    });

    async function performFetch(url, config = {}) {
        validateHost(url);
        let lastError = null;

        for (let attempt = 0; attempt <= retries; attempt += 1) {
            try {
                const now = Date.now();
                const waitMs = Math.max(0, lastRequestAt + minDelayMs - now);
                if (waitMs > 0) await sleep(waitMs, options.signal);
                lastRequestAt = Date.now();
                options.onRequest?.(url);
                const response = await client.get(url, { signal: options.signal, ...config });
                if (isBrowserCheck(response.data)) throw Object.assign(new Error('Kaynak tarayıcı doğrulaması istiyor.'),{code:'SOURCE_BROWSER_CHECK',response});
                if (options.onResponse) {try {await options.onResponse(url,response);}catch(cause){throw Object.assign(new Error('Kaynak kaydı saklanamadı.'),{code:'SOURCE_STORAGE_ERROR',cause});}}
                return response;
            } catch (error) {
                lastError = error;
                if (['SOURCE_STORAGE_ERROR','SOURCE_BROWSER_CHECK'].includes(error.code)) break;
                if (attempt === retries) break;

                const status = Number(error?.response?.status || 0);
                if (options.signal?.aborted || (status >= 400 && status < 500 && ![408, 429].includes(status))) break;
                const retryAfterHeader = error?.response?.headers?.['retry-after'];
                const retryAfterSeconds = Number.parseInt(retryAfterHeader, 10);
                const retryAfterMs = Number.isFinite(retryAfterSeconds)
                    ? retryAfterSeconds * 1000 : Math.max(0, Date.parse(retryAfterHeader) - Date.now()) || 0;
                const backoffMs = status === 429 || status === 503
                    ? Math.max(retryAfterMs, retryDelayMs * 8 * (attempt + 1))
                    : retryDelayMs * (attempt + 1);

                await sleep(backoffMs, options.signal);
            }
        }

        if (options.onError && lastError.code !== 'SOURCE_STORAGE_ERROR' && !options.signal?.aborted) {try{await options.onError(url,lastError);}catch(cause){throw Object.assign(new Error('Kaynak hata kaydı saklanamadı.'),{code:'SOURCE_STORAGE_ERROR',cause});}}
        throw lastError;
    }

    // A single limiter is shared by directory, sitemap, course and exam requests.
    function fetch(url, config = {}) {
        const result = serial.then(() => performFetch(url, config));
        serial = result.catch(() => {});
        return result;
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
