const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { sourceUrl, discoverUniversities, discoverDepartments, discoverCourses, sitemapEntries, examStem } = require('../scraper/live-discovery');
const { parseExamDocument, pageLinks, crawlCourseComplete, crawlExamComplete, sameExamIdentity } = require('../scraper/coverage-crawler');
const { inferCorrectOption } = require('../scraper/lolonolo-crawler');
const { createScraperHttpClient, sleep } = require('../scraper/http-client');

const wrap = content => `<html><body><main><article>${content}</article></main></body></html>`;
const seed = { department_url: 'https://lolonolo.com/ankuzef/web/', department_name: 'Web' };
function question(n, valid = true) {
    return `<div class="hdq_question"><h3 class="hdq_question_heading">${n}. Test question ${n}?</h3>${['A','B','C','D'].map((letter,i)=>`<label class="hdq_label_answer"><input title="${letter}) Option ${letter}" value="${valid && i===0?1:0}"></label>`).join('')}</div>`;
}

test('only canonical public source URLs enter the frontier', () => {
    assert.equal(sourceUrl('/auzef/web#questions'), 'https://lolonolo.com/auzef/web/');
    assert.equal(sourceUrl('https://www.lolonolo.com/auzef/web/?utm_source=test'), 'https://lolonolo.com/auzef/web/');
    for (const url of ['http://127.0.0.1/private','https://lolonolo.com.evil.test/x','javascript:alert(1)','https://user:pass@lolonolo.com/','/wp-admin/tools.php']) assert.equal(sourceUrl(url),null);
});

test('discovery is restricted to the four explicit source roots', () => {
    const universities = discoverUniversities('<nav><a href="/other-auzem/">Other</a></nav>');
    assert.deepEqual(universities.map(u=>u.key).sort(), ['ANADOLU_AOF','ANKUZEF','ATATURK_AOF','AUZEF']);
});

test('live catalog includes formerly excluded departments without importing common courses', () => {
    const entries = discoverDepartments(wrap('<table><tr><td><a href="/anadolu-aof/aof-emlak-yonetimi-onlisans/">Emlak Yönetimi</a></td></tr><tr><td><a href="/anadolu-aof/aof-yapay-zeka-destekli-kodlama/">Yapay Zekâ</a></td></tr></table><table><tr><td>Ortak Dersler</td></tr><tr><td><a href="/anadolu-aof/turk-dili-1/">Türk Dili I</a></td></tr></table>'), { key:'ANADOLU_AOF',name:'Anadolu',baseUrl:'https://lolonolo.com/anadolu-aof/' });
    assert.equal(entries.length,2);
    assert(entries.some(e=>e.department_name==='Emlak Yönetimi'));
});



test('course parser inherits nested-table year and records unlinked courses, not descriptions', () => {
    const html = wrap('<table><tr><td>2. Sınıf<table><tr><td>Güz Dönemi</td></tr><tr><td><a href="/ankuzef/python/">Python</a></td></tr><tr><td>Yazılım Testi</td></tr><tr><td>Bahar Dönemi</td></tr><tr><td>Veritabanı Yönetimi</td></tr></table></td></tr></table><table><tr><td>2. Sınıf Ders İçerikleri</td></tr><tr><td>Python</td><td>Yazılım geliştirme hakkında açıklama.</td></tr></table>');
    const courses = discoverCourses(html,seed);
    assert.equal(courses.length,3);
    assert(courses.every(c=>c.year_number===2));
    assert.equal(courses[1].course_url,null);
    assert.equal(courses[1].semester,'guz');
    assert.equal(courses[2].semester,'bahar');
});

test('all exam parsers are checked and missing answers prevent a complete result', () => {
    const complete = parseExamDocument(wrap(question(1)+question(2)));
    assert.equal(complete.questions.length,2);
    assert.equal(complete.complete,true);
    const partial = parseExamDocument(wrap(question(1)+question(2,false)));
    assert.equal(partial.expected_count,2);
    assert.equal(partial.complete,false);
});

test('pagination follows pages of the same resource, not the next article', () => {
    const pages = pageLinks('<div class="page-links"><a href="/2026/11/01/python-vize/2/">2</a><a href="https://evil.test/2/">offsite</a></div><a rel="next" href="/2026/11/02/other-exam/">next article</a>', 'https://lolonolo.com/2026/11/01/python-vize/');
    assert.deepEqual(pages,['https://lolonolo.com/2026/11/01/python-vize/2/']);
});

test('course discovery keeps unit quizzes even when year-labelled exams exist', async () => {
    const html=wrap('<a href="/2026/11/01/python-2025-2026-vize-sorulari/">Python 2025-2026 Vize</a><a href="/2026/11/02/python-unite-1/">1 - Ünite</a>');
    const result=await crawlCourseComplete({course_url:'https://lolonolo.com/auzef/python/',course_slug:'python',course_name:'Python',year_label:'1. Yil Guz'}, {http:{fetchHtml:async()=>html}});
    assert.equal(result.exams.length,2);
});

test('sitemaps retain semester numbers in course identities', () => {
    const result=sitemapEntries('<urlset><url><loc>https://lolonolo.com/2026/11/01/turk-dili-1-2025-2026-final/</loc><lastmod>2026-11-06</lastmod></url><url><loc>https://evil.test/exam</loc></url></urlset>');
    assert.equal(result.pages.length,1);
    assert.equal(examStem(result.pages[0].url),'turk-dili-1');
});

test('a redirect to a different exam cannot import unrelated questions', async () => {
    const response={data:wrap(question(1)+question(2)),request:{res:{responseUrl:'https://lolonolo.com/2026/11/01/math-2025-2026-vize/'}}};
    await assert.rejects(crawlExamComplete({exam_url:'https://lolonolo.com/2026/11/01/python-2025-2026-vize/',title:'Python Vize'},{http:{fetch:async()=>response}}),{code:'SOURCE_REDIRECT_MISMATCH'});
});

test('pause interrupts rate-limit/backoff waiting immediately', async () => {
    const controller=new AbortController();
    const waiting=sleep(60000,controller.signal);
    controller.abort();
    await assert.rejects(waiting,{code:'SCRAPER_CANCELLED'});
});

test('roman-numeral canonical redirects retain the same unit, year and exam type', () => {
    const prefix='https://lolonolo.com/2026/10/12/';
    assert(sameExamIdentity(prefix+'ankuzef-bilgi-i-unite-5-deneme/',prefix+'ankuzef-bilgi-1-unite-5-deneme/'));
    assert(!sameExamIdentity(prefix+'ankuzef-bilgi-i-unite-5-deneme/',prefix+'ankuzef-bilgi-1-unite-7-deneme/'));
    assert(!sameExamIdentity(prefix+'python-2025-2026-vize/',prefix+'python-2025-2027-vize/'));
});

test('an answer word starting A-E is matched to its option text, not mistaken for a letter', () => {
    const options={A:'Adana',B:'Bolu',C:'Ankara',D:'Denizli'};
    assert.equal(inferCorrectOption(options,'Ankara'),'C');
    assert.equal(inferCorrectOption(options,'B) Bolu'),'B');
    assert.equal(inferCorrectOption(options,'D'),'D');
    assert.equal(inferCorrectOption({A:'Sinir sistemi',B:'Kas sistemi'},'sistemi'),null);
    const parsed=parseExamDocument(wrap('<table><tr><td>1. Başkent hangisidir? A) Adana B) Bolu C) Ankara D) Denizli Doğru Cevap: Ankara</td></tr></table>'));
    assert.equal(parsed.questions[0]?.correct_option,'C');
    assert.equal(parsed.questions[0]?.option_d,'Denizli');
});

test('HTTP client serializes concurrent requests and does not retry permanent 404s', async () => {
    let active=0,maxActive=0,missing=0;
    const server=http.createServer((req,res)=>{
        active++;maxActive=Math.max(active,maxActive);
        setTimeout(()=>{active--;if(req.url==='/missing'){missing++;res.writeHead(404);}res.end('ok');},15);
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    try {
        const root=`http://127.0.0.1:${server.address().port}`;
        const client=createScraperHttpClient({minDelayMs:5,retries:2,retryDelayMs:2,allowedHosts:['127.0.0.1']});
        await Promise.all([client.fetch(root+'/a'),client.fetch(root+'/b')]);
        assert.equal(maxActive,1);
        await assert.rejects(client.fetch(root+'/missing'));
        assert.equal(missing,1);
        await assert.rejects(client.fetch('https://example.com/'),/kapsamı/);
    } finally { await new Promise(resolve=>server.close(resolve)); }
});

test('ambiguous answer flags, duplicate numbers, numbering gaps and missing media are never complete', () => {
 assert.equal(parseExamDocument(wrap(question(1).replace('value="0"','value="1"'))).complete,false);
 assert.equal(parseExamDocument(wrap(question(1)+question(1))).complete,false);
 assert.equal(parseExamDocument(wrap(question(1)+question(3))).complete,false);
 assert.equal(parseExamDocument(wrap(question(1).replace('</h3>','<img src="/formula.png"></h3>'))).complete,true);
 assert.equal(inferCorrectOption({A:'Ankara ili',B:'Bolu'},'Ankara'),null);
});

test('a contradictory explicit answer key prevents publication', () => {
 const html = question(1).replace('</div>', '<div class="hdq_question_after_text">Doğru Cevap: B) Option B</div></div>');
 assert.equal(parseExamDocument(wrap(html)).complete,false);
});

test('explicit answer letter and answer text must agree',()=>{assert.equal(inferCorrectOption({A:'Adana',B:'Bolu',C:'Ankara'},'B) Ankara'),null)});

test('partial and empty sources are processed with warnings instead of blocking an exam', async()=>{
 const url='https://lolonolo.com/2026/11/01/python-2025-2026-vize/';
 for(const html of [wrap(question(1)+question(2,false)),wrap('<p>No questions</p>')]){
  const r=await crawlExamComplete({exam_url:url,title:'Python Vize'},{http:{fetch:async()=>({data:html,request:{res:{responseUrl:url}}})}});
  assert.equal(r.complete,false);assert(r.warnings.length);assert(r.questions.length<=2);
 }
});

test('all source questions survive missing choices, unknown keys and images',()=>{
 const html=wrap(question(1,false)+question(2).replace(/<label class="hdq_label_answer"><input title="D[^<]+<\/label>/,'')+question(3).replace('</h3>','<img src="https://lolonolo.com/formula.png" alt="Formül"></h3>'));
 const result=parseExamDocument(html);
 assert.equal(result.questions.length,3);
 assert.equal(result.questions[0].correct_option,null);
 assert.equal(result.questions[1].option_d,null);
 assert.equal(result.questions[2].source_content.media[0].url,'https://lolonolo.com/formula.png');
});

test('numbered text questions are retained without choices or an answer',()=>{const r=parseExamDocument(wrap('<p>1. Kaynakta yalnızca soru metni bulunan bir soru?</p>'));assert.equal(r.questions.length,1);assert.equal(r.questions[0].correct_option,null);assert.equal(r.questions[0].option_a,null)});

test('course tables accept combined year/term headers and inherited nested headings',()=>{const html=wrap('<table><tr><td>1. Sınıf Güz</td></tr><tr><td><table><tr><td><a href="/auzef/law/">Anayasa Hukuku</a></td></tr><tr><td>1. Sınıf Bahar</td></tr><tr><td><a href="/auzef/admin/">İdare Hukuku</a></td></tr></table></td></tr><tr><td>Bölüm tanıtımı</td></tr></table>');const result=discoverCourses(html,seed);assert.equal(result.length,2);assert.equal(result[0].semester,'guz');assert.equal(result[1].semester,'bahar');assert(result.every(c=>c.year_number===1));});
test('exam identity never mixes different numbered practice exams',()=>{
 const p='https://lolonolo.com/2022/04/10/';
 assert.equal(sameExamIdentity(p+'bilim-final-deneme-sinavi-8/',p+'bilim-final-deneme-sinavi-9/'),false);
 assert.equal(sameExamIdentity(p+'bilim-2021-vize/',p+'bilim-2022-vize/'),false);
});
test('all choices survive repeated labels and more than five alternatives',()=>{
 const html=wrap(question(1).replace('</div>','<label class="hdq_label_answer"><input title="A) Second A" value="0"></label><label class="hdq_label_answer"><input title="F) Sixth choice" value="0"></label></div>'));
 const q=parseExamDocument(html).questions[0];
 assert.equal(q.source_content.choices.length,6);assert.equal(q.correct_option,null);
 assert(q.source_content.quality_issues.includes('AMBIGUOUS_ANSWER'));
});
test('question parser ignores quizzes outside the source article',()=>{
 const html=wrap(question(1))+'<aside>'+question(2)+'</aside>';
 assert.equal(parseExamDocument(html).questions.length,1);
});
test('a successful HTTP browser-check page is not cached as educational content',async()=>{
 let hits=0,saved=0,failures=0;
 const server=http.createServer((req,res)=>{hits++;res.end('<html>Checking your browser HASHCASH_CONFIG</html>')});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try {const client=createScraperHttpClient({minDelayMs:1,retries:2,onResponse:()=>saved++,onError:()=>failures++});await assert.rejects(client.fetch('http://127.0.0.1:'+server.address().port),{code:'SOURCE_BROWSER_CHECK'});assert.equal(hits,1);assert.equal(saved,0);assert.equal(failures,1);}
 finally{await new Promise(resolve=>server.close(resolve));}
});
test('failure to save source evidence never repeats an HTTP request',async()=>{
 let hits=0;const server=http.createServer((req,res)=>{hits++;res.end('<main>Valid source content</main>')});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try {const client=createScraperHttpClient({retries:2,onResponse:()=>{throw Error('Storage unavailable')}});await assert.rejects(client.fetch('http://127.0.0.1:'+server.address().port),{code:'SOURCE_STORAGE_ERROR'});assert.equal(hits,1);}
 finally{await new Promise(resolve=>server.close(resolve));}
});
test('pagination preserves repeated source question numbers without discarding content',async()=>{
 const url='https://lolonolo.com/2026/11/01/python-vize/';const pages={
  [url]:wrap(question(1))+'<div class="page-links"><a href="'+url+'2/">2</a></div>',
  [url+'2/']:wrap(question(1).replace('Test question 1?','Second page question?'))
 };
 const result=await crawlExamComplete({exam_url:url},{http:{fetch:async u=>({data:pages[u],request:{res:{responseUrl:u}}})}});
 assert.equal(result.questions.length,2);assert.equal(result.questions[1].source_content.original_number,1);
 assert.equal(result.questions[1].source_content.source_page,url+'2/');
});
test('unlinked courses use only a unique sitemap URL within their university',()=>{
 const {findCourseCandidate,courseTitleMatches}=require('../scraper/course-resolver');
 const root='https://lolonolo.com/auzef/';
 assert.equal(findCourseCandidate('Uluslararası Ticaret Hukuku',root,[root+'uluslararasi-ticaret-hukuku/','https://lolonolo.com/anadolu-aof/uluslararasi-ticaret-hukuku/']),root+'uluslararasi-ticaret-hukuku/');
 assert(courseTitleMatches('Uluslararası Ticaret Hukuku','AUZEF Uluslararası Ticaret Hukuku'));
 assert(!courseTitleMatches('Türk Dili I','Türk Dili II'));
 assert.equal(findCourseCandidate('Python',root,[root+'python/',root+'auzef-python/']),null);
});
test('course fallback search is bounded and never takes another course with a similar name',async()=>{
 const url='https://lolonolo.com/auzef/psikoloji/';let searches=0;
 const result=await crawlCourseComplete({course_url:url,course_name:'Psikoloji',course_slug:'psikoloji'},{http:{fetchHtml:async u=>{if(u===url)return wrap('<p>No links yet</p>');searches++;return wrap('<a href="/2026/11/01/sosyal-psikoloji-2025-2026-vize/">Sosyal Psikoloji 2025-2026 Vize</a>')}}});
 assert.equal(result.exams.length,0);assert(searches<=2);
});
test('a user pause is not reported as a source access failure',async()=>{
 const controller=new AbortController();let errors=0;const server=http.createServer((req,res)=>setTimeout(()=>res.end('ok'),100));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{const client=createScraperHttpClient({signal:controller.signal,onError:()=>errors++});const waiting=client.fetch('http://127.0.0.1:'+server.address().port);setTimeout(()=>controller.abort(),10);await assert.rejects(waiting);assert.equal(errors,0);}finally{await new Promise(resolve=>server.close(resolve));}
});
test('course-page questions are included even when dated exam links also exist',async()=>{
 const url='https://lolonolo.com/auzef/python/';const html=wrap('<a href="/2026/11/01/python-2025-2026-vize/">Python 2025-2026 Vize</a>'+question(1));
 const r=await crawlCourseComplete({course_url:url,course_name:'Python',course_slug:'python',year_label:'1. Yıl Güz'},{http:{fetchHtml:async()=>html}});
 assert.equal(r.exams.length,2);assert(r.exams.some(e=>e.exam_url===url));
});

test('discovers graduation, three-course and abbreviated make-up exam links', async () => {
    const url = 'https://lolonolo.com/auzef/istatistik/';
    const root = '/2026/09/11/istatistik-';
    const html = wrap('<a href="' + root + '2026-mezuniyet-sorulari/">2026 Mezuniyet Sorulari</a>'
        + '<a href="' + root + 'uc-ders-sorulari/">Uc Ders Sorulari</a>'
        + '<a href="' + root + '2025-26-but-sorulari/">2025-26 But Sorulari</a>');
    const result = await crawlCourseComplete({course_url:url, course_name:'Istatistik', course_slug:'istatistik'}, {
        http:{fetchHtml:async()=>html}
    });
    assert.deepEqual(result.exams.map(exam=>exam.exam_type), ['tek_ders', 'tek_ders', 'butunleme']);
    assert.equal(examStem(url.replace('/auzef/istatistik/', root + 'uc-ders-sorulari/')), 'istatistik');
});
