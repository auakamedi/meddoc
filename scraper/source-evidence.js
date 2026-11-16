const crypto = require('node:crypto');
const { gzipSync } = require('node:zlib');
const PARSER_VERSION = 'source-fidelity-4';
function isBrowserCheck(body) {
    return typeof body === 'string' && /HASHCASH_CONFIG|Checking your browser|cf-chl-|verify you are human|captcha-container/i.test(body);
}
function classifyError(error) {
    const status = Number(error.response?.status || 0);
    if (isBrowserCheck(error.response?.data) || error.code === 'SOURCE_BROWSER_CHECK') return {code:'SOURCE_BROWSER_CHECK',category:'access',retryable:false,pause:true,message:'Kaynak site tarayıcı doğrulaması istiyor (HTTP '+(status||200)+'). Mevcut veriler korundu; kaynak erişimi sağlandıktan sonra devam edilebilir.'};
    if ([401,403].includes(status)) return {code:'SOURCE_ACCESS_DENIED',category:'access',retryable:false,pause:true,message:'Kaynak site erişimi reddetti (HTTP '+status+'). Veriler korundu.'};
    if ([404,410].includes(status)) return {code:'SOURCE_PAGE_MISSING',category:'source',retryable:false,message:'Kaynak sayfa bulunamadı veya kaldırıldı (HTTP '+status+').'};
    if ([429,503].includes(status)) return {code:'SOURCE_RATE_LIMIT',category:'access',retryable:true,message:'Kaynak istek sınırı veya geçici servis hatası (HTTP '+status+').'};
    return {code:error.code || (status ? 'HTTP_'+status : 'SOURCE_ERROR'),category:status?'network':'parser',retryable:!error.permanent,message:error.message};
}
async function saveSourceDocument(query, runId, url, response) {
    if (typeof response.data !== 'string') return;
    const body = response.data;
    const digest = crypto.createHash('sha256').update(body).digest('hex');
    await query(`INSERT INTO scrape_documents(source_url,final_url,content_hash,content_gzip,content_type,http_status,fetched_at,last_checked_at,run_id,parser_version)
        VALUES($1,$2,$3,$4,$5,$6,NOW(),NOW(),$7,$8)
        ON CONFLICT(source_url) DO UPDATE SET final_url=EXCLUDED.final_url,content_hash=EXCLUDED.content_hash,content_gzip=EXCLUDED.content_gzip,
        content_type=EXCLUDED.content_type,http_status=EXCLUDED.http_status,fetched_at=NOW(),last_checked_at=NOW(),run_id=EXCLUDED.run_id,parser_version=EXCLUDED.parser_version,last_error=NULL`,
    [url,response.request?.res?.responseUrl || url,digest,gzipSync(body,{level:1}),response.headers?.['content-type'] || 'text/html',response.status || 200,runId,PARSER_VERSION]);
}
async function saveSourceFailure(query, runId, url, error) {
    const classified = classifyError(error);
    await query(`INSERT INTO scrape_documents(source_url,http_status,last_checked_at,last_error,run_id,parser_version)
        VALUES($1,$2,NOW(),$3,$4,$5) ON CONFLICT(source_url) DO UPDATE SET http_status=EXCLUDED.http_status,last_checked_at=NOW(),last_error=EXCLUDED.last_error,run_id=EXCLUDED.run_id`,
    [url,error.response?.status || null,classified.code+': '+classified.message,runId,PARSER_VERSION]);
}
module.exports={PARSER_VERSION,isBrowserCheck,classifyError,saveSourceDocument,saveSourceFailure};
