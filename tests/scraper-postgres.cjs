// Run only against an explicitly named disposable database (never production).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const database = new URL(process.env.DATABASE_URL || '');
assert.match(database.pathname, /^\/meddoc_scraper_test_[a-z0-9_]+$/);
process.env.SCRAPER_RUNTIME_DIR = fs.mkdtempSync(path.join(os.tmpdir(),'meddoc-scraper-test-'));
process.env.SCRAPER_MODE = 'full';
process.env.SCRAPER_UNIVERSITY_KEY = 'ANKUZEF';
const { query, closePool } = require('../db-v2');
const { runScraperQueue } = require('../scripts/run-scraper-queue');
const store = require('../scraper/queue-store');
const wrap = value=>`<main><article>${value}</article></main>`;
const q = (n)=>`<div class="hdq_question"><h3 class="hdq_question_heading">${n}. Fixture question?</h3>${['A','B','C','D'].map((c,i)=>`<label class="hdq_label_answer"><input title="${c}) Option ${c}" value="${i===0?1:0}"></label>`).join('')}</div>`;
const examUrl = 'https://lolonolo.com/2026/11/01/python-2025-2026-vize-sorulari/';
const fixtures = {
    'https://lolonolo.com/':'<nav><a href="/ankuzef/">Ankuzef</a></nav>',
    'https://lolonolo.com/ankuzef/':wrap('<table><tr><td><a href="/ankuzef/web/">Web</a></td></tr></table>'),
    'https://lolonolo.com/sitemap.xml':'<sitemapindex><sitemap><loc>https://lolonolo.com/sitemap-index-1.xml</loc></sitemap></sitemapindex>',
    'https://lolonolo.com/sitemap-index-1.xml':`<urlset><url><loc>${examUrl}</loc><lastmod>2026-11-07</lastmod></url></urlset>`,
    'https://lolonolo.com/ankuzef/web/':wrap('<table><tr><td>1. Sınıf</td></tr><tr><td>Güz Dönemi</td></tr><tr><td><a href="/ankuzef/python/">Python</a></td></tr><tr><td>Henüz Bağlantısız Ders</td></tr></table>'),
    'https://lolonolo.com/ankuzef/python/':wrap(`<a href="${examUrl}">Python 2025-2026 Vize</a>`),
    [examUrl]:wrap(q(1)+q(2))
};
const hits = {};
const http = {
    async fetch(url) { assert(url in fixtures,`Unexpected fixture URL ${url}`);hits[url]=(hits[url]||0)+1;return {data:fixtures[url],request:{res:{responseUrl:url}}}; },
    async fetchHtml(url) {return (await this.fetch(url)).data;}
};

async function main() {
    await query(fs.readFileSync(path.join(__dirname,'..','schema-v2.sql'),'utf8'));
    const first=await runScraperQueue({ http, taskLimit:7 });
    assert.equal(first.status,'cancelled');
    assert.equal((await query('SELECT COUNT(*)::int count FROM questions')).rows[0].count,0);
    assert.equal((await query('SELECT COUNT(*)::int count FROM exams')).rows[0].count,1);
    assert.equal(hits[examUrl] || 0,0,'Exam metadata must be saved before any question page is fetched');
    const resumed=await runScraperQueue({http,resumeRunId:first.runId});
    assert.equal(resumed.status,'success');
    assert.equal(resumed.summary.queue.unavailable,0);
    assert.equal(resumed.summary.complete,true);
    assert.equal(hits[examUrl],1);
    await runScraperQueue({http,resumeRunId:first.runId});
    assert.equal(hits[examUrl],1,'Resume must not download completed exams again');
    fixtures[examUrl] = wrap(q(1).replace('Fixture question?', 'Fresh source question?')+q(2));
    await runScraperQueue({http});
    assert.equal(hits[examUrl],2,'A fresh manual run must fetch existing source exams again');
    assert.equal((await query('SELECT COUNT(*)::int count FROM questions')).rows[0].count,2);
    assert.equal((await query('SELECT question_text FROM questions WHERE question_no=1')).rows[0].question_text,'Fresh source question?');
    const record=(await query('SELECT id,exam_id,question_no,question_text FROM questions ORDER BY question_no LIMIT 1')).rows[0];
    const user=(await query("INSERT INTO users(email,password_hash,first_name,last_name) VALUES('fixture@example.invalid','fixture','Fixture','User') RETURNING id")).rows[0];
    await query('INSERT INTO user_question_reviews(user_id,question_id) VALUES($1,$2)',[user.id,record.id]);
    const task=(await query("SELECT payload FROM scrape_tasks WHERE kind='exam' LIMIT 1")).rows[0].payload;
    const cached=await store.cacheGet(first.runId,'exam',examUrl);
    cached.questions[0].question_text='Updated fixture question';
    await store.saveExam(task.parent_id,task,cached);
    const updated=(await query('SELECT id,question_text FROM questions WHERE exam_id=$1 AND question_no=$2',[record.exam_id,record.question_no])).rows[0];
    assert.equal(updated.id,record.id);
    assert.equal(updated.question_text,'Updated fixture question');
    assert.equal((await query('SELECT COUNT(*)::int count FROM user_question_reviews')).rows[0].count,1);
    await store.saveExam(task.parent_id,task,{questions:[cached.questions[0]],complete:false});
    const other = {...task,exam_url:'https://lolonolo.com/2026/11/02/another-exam/'};
    await store.saveExam(task.parent_id,other,cached);
    assert.equal((await query('SELECT COUNT(*)::int count FROM exams')).rows[0].count,2);
    const otherId=await store.saveExam(task.parent_id,other,{questions:[],complete:false});
    assert.equal((await query("SELECT COUNT(*)::int count FROM questions WHERE exam_id=$1 AND source_content->>'retained_from_previous_source'='true'",[otherId])).rows[0].count,2,'Empty fresh sources preserve old questions but exclude them from current-source grading');
    await query("UPDATE questions SET source_content='null'::jsonb WHERE exam_id=$1",[otherId]);
    await store.saveExam(task.parent_id,other,{questions:[],complete:false});
    assert.equal((await query("SELECT COUNT(*)::int count FROM questions WHERE exam_id=$1 AND jsonb_typeof(source_content)='object' AND source_content->>'retained_from_previous_source'='true'",[otherId])).rows[0].count,2);
    assert.equal((await query('SELECT COUNT(*)::int count FROM questions')).rows[0].count,4);
    const ungraded={...cached.questions[0],question_no:3,question_text:'Incomplete source question',option_a:'Only source choice',option_b:null,option_c:null,option_d:null,option_e:null,correct_option:null,source_content:{html:'<p>Source</p>',media:[{url:'https://lolonolo.com/question.png',option:null}]}};
    await store.saveExam(task.parent_id,task,{questions:[ungraded],complete:false});
    const stored=(await query('SELECT correct_option,option_b,source_content FROM questions WHERE exam_id=$1 AND question_no=3',[record.exam_id])).rows[0];
    assert.equal(stored.correct_option,null);assert.equal(stored.option_b,null);assert.equal(stored.source_content.media.length,1);
    const oldUniversity=await store.saveUniversity({key:'AUZEF',name:'AUZEF',baseUrl:'https://lolonolo.com/auzef/'});
    const embedded={department_url:'https://lolonolo.com/auzef/iuc-auzem-pazarlama-on-lisans-uzaktan/',department_name:'İÜC AUZEM Pazarlama',reassign_university:true};
    const legacyDepartment=await store.saveDepartment({...embedded,reassign_university:false},oldUniversity);
    const legacyCourse=await store.saveCourse({course_name:'Fixture course',course_slug:'fixture',course_url:'https://lolonolo.com/auzef/fixture/',year_number:1,semester:'guz',year_label:'1. Yil Guz'},legacyDepartment,1);
    const iuc=await store.saveUniversity({key:'IUC_AUZEM',name:'İÜC AUZEM',baseUrl:embedded.department_url});
    assert.equal(await store.saveDepartment(embedded,iuc),legacyDepartment);
    assert.equal((await query('SELECT department_id FROM courses WHERE id=$1',[legacyCourse])).rows[0].department_id,legacyDepartment);
    assert.equal((await query('SELECT university_id FROM departments WHERE id=$1',[legacyDepartment])).rows[0].university_id,iuc);
    const schedulingRun=(await query("INSERT INTO scrape_runs(source_name,mode,status) VALUES('fixture','full','running') RETURNING id")).rows[0].id;
    await store.enqueue(schedulingRun,'question','https://lolonolo.com/2026/11/01/questions/',{},0);
    await store.enqueue(schedulingRun,'course','https://lolonolo.com/ankuzef/fixture-course/',{},99);
    await store.enqueue(schedulingRun,'exam','https://lolonolo.com/2026/11/01/fixture/',{},0);
    await store.enqueue(schedulingRun,'department','https://lolonolo.com/ankuzef/fixture/',{},99);
    const departmentTask=await store.claim(schedulingRun);
    assert.equal(departmentTask.kind,'department');
    assert.equal(await store.claim(schedulingRun),null,'A running earlier stage blocks later stages');
    await query("UPDATE scrape_tasks SET status='pending',available_at=NOW()+INTERVAL '1 hour' WHERE id=$1",[departmentTask.id]);
    assert.equal(await store.claim(schedulingRun),null,'Earlier-stage retry backoff blocks later stages');
    await query("UPDATE scrape_tasks SET status='done' WHERE id=$1",[departmentTask.id]);
    for(const kind of ['course','exam','question']){const next=await store.claim(schedulingRun);assert.equal(next.kind,kind);await query("UPDATE scrape_tasks SET status='done' WHERE id=$1",[next.id]);}
    await store.enqueue(schedulingRun,'course','https://lolonolo.com/a/',{parent_id:'branch-A'},99);
    await store.enqueue(schedulingRun,'course','https://lolonolo.com/b/',{parent_id:'branch-B'},0);
    await store.enqueue(schedulingRun,'exam','https://lolonolo.com/a/exam/',{parent_id:'branch-A'},99);
    await store.enqueue(schedulingRun,'question','https://lolonolo.com/a/exam/',{parent_id:'branch-A'},99);
    for(const kind of ['course','exam','question']){const next=await store.claim(schedulingRun,kind==='course'?null:'branch-A');assert.equal(next.payload.parent_id,'branch-A');assert.equal(next.kind,kind);await query("UPDATE scrape_tasks SET status='done' WHERE id=$1",[next.id]);}
    assert.equal((await store.claim(schedulingRun,'branch-A')).payload.parent_id,'branch-B');
    const {saveSourceDocument,saveSourceFailure}=require('../scraper/source-evidence');
    const source='https://lolonolo.com/fixture/';
    await saveSourceDocument(query,first.runId,source,{data:'<html>Original evidence</html>',status:200});
    await saveSourceFailure(query,first.runId,source,{response:{status:403,data:'Checking your browser'}});
    const evidence=(await query('SELECT content_gzip,last_error FROM scrape_documents WHERE source_url=$1',[source])).rows[0];
    assert.equal(require('node:zlib').gunzipSync(evidence.content_gzip).toString(),'<html>Original evidence</html>');assert.match(evidence.last_error,/SOURCE_BROWSER_CHECK/);
    const identityExam={...task,exam_url:'https://lolonolo.com/2026/11/02/stable-identities/'};
    const qA={...cached.questions[0],question_no:1,source_content:{source_question_id:'question-A'}};
    const qB={...cached.questions[1],question_no:2,source_content:{source_question_id:'question-B'}};
    const identityExamId=await store.saveExam(task.parent_id,identityExam,{questions:[qA,qB],complete:true});
    const identityBefore=(await query('SELECT id,source_content FROM questions WHERE exam_id=$1',[identityExamId])).rows;
    const identityA=identityBefore.find(q=>q.source_content.source_question_id==='question-A').id;
    await query('INSERT INTO user_question_reviews(user_id,question_id) VALUES($1,$2)',[user.id,identityA]);
    await store.saveExam(task.parent_id,identityExam,{questions:[{...qB,question_no:1},{...qA,question_no:2}],complete:true});
    assert.equal((await query("SELECT id FROM questions WHERE exam_id=$1 AND question_no=2",[identityExamId])).rows[0].id,identityA);
    assert.equal((await query('SELECT COUNT(*)::int count FROM user_question_reviews WHERE question_id=$1',[identityA])).rows[0].count,1);
    let blockedRequests=0;
    const blocked=await runScraperQueue({browserCheckDelays:[0],http:{fetchHtml:async()=>{blockedRequests++;throw Object.assign(new Error('403'),{response:{status:403,data:'Checking your browser HASHCASH_CONFIG'}});}}});
    assert.equal(blocked.status,'cancelled');assert.match(blocked.summary.pause_reason,/403/);assert.equal(blockedRequests,2,'Browser checks must stop after the configured retries without draining the remaining queue');
    console.log('PASS: persistent resume, no duplicate fetch/import, unavailable source reporting, transactional rollback, and question/review ID preservation');
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>closePool());
