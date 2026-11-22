const {test}=require('node:test');
const assert=require('node:assert/strict');
const middleware=require('../middleware/search-indexing');
function header(path){let value,next=false;middleware({path: path.split('?')[0], originalUrl:path},{setHeader(name,v){assert.equal(name,'X-Robots-Tag');value=v}},()=>{next=true});assert(next);return value;}
test('private pages and early payment callbacks are excluded without excluding public content',()=>{
 for(const path of ['/api/payment/iyzico/callback','/api/payment/iyzico/availability','/api/subscription/resume','/ADMIN/access','/admin.html','/profil','/ayarlar','/odeme','/healthz','/readyz','/offline.html','/iyzico-checkout.html','/privacy-policy','/refund-policy.html','/distance-selling.html','/.well-known/ard.json','/manifest.json','/%61pi/login','/?paymentOrder=sample','/login.html?token=sample']) assert.match(header(path),/noindex/,path);
 for(const path of ['/','/?utm_source=telegram','/login.html','/register.html','/about.html','/arsiv','/arsiv/ders/ornek/id','/arsiv/sinav/ornek/id','/gecme-notu','/robots.txt','/sitemap.xml','/sitemap-arsiv-sinav-0.xml','/icons/icon-192x192.png','/css/archive.css']) assert.equal(header(path),undefined,path);
});
