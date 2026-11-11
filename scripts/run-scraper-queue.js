const { statfs } = require('node:fs/promises');
const { query, pool, closePool } = require('../db-v2');
const { validateRuntimeConfig } = require('../config');
const store = require('../scraper/queue-store');
const {UNIVERSITY_SEED_CONFIG}=require('../scraper/constants');
const {findCourseCandidate}=require('../scraper/course-resolver');
const {PARSER_VERSION,classifyError,saveSourceDocument,saveSourceFailure}=require('../scraper/source-evidence');
const { createScraperHttpClient, sleep } = require('../scraper/http-client');
const { SOURCE_ORIGIN, sourceUrl, discoverUniversities, discoverDepartments, discoverCourses, sitemapEntries, examStem, normalizeCourseStem } = require('../scraper/live-discovery');
const { crawlCourseComplete, crawlExamComplete } = require('../scraper/coverage-crawler');
const { getStopRequest, clearStopRequest, getJobState, clearJobState } = require('../scraper/admin-runner');

async function runScraperQueue(overrides = {}) {
    validateRuntimeConfig();
    const lock = await pool.connect();
    const locked = await lock.query('SELECT pg_try_advisory_lock(91826473) AS acquired');
    if (!locked.rows[0].acquired) { lock.release(); throw new Error('Başka bir tarama zaten çalışıyor.'); }
    const controller = new AbortController();
    let stopped = false;
    const stop = () => { stopped = true; controller.abort(); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    let runId;
    let currentTask;
    let heartbeat;
    let lastCheckpoint = 0;
    let nextDiskCheck = 0;
    let processed = 0;
    const browserCheckDelays = overrides.browserCheckDelays ?? [5, 15, 30].map(minutes => minutes * 60_000);
    let consecutiveBrowserChecks = 0;
    let summary = {};
    const http = overrides.http || createScraperHttpClient({
        minDelayMs: Number(process.env.SCRAPER_REQUEST_DELAY_MS) || 2500, retries: 2, timeoutMs: 25000,
        allowedHosts: ['lolonolo.com', 'www.lolonolo.com'], signal: controller.signal,
        onResponse: (url,response)=>saveSourceDocument(query,runId,url,response),
        onError: (url,error)=>saveSourceFailure(query,runId,url,error),
        onRequest: () => { summary.requests = (summary.requests || 0) + 1; }
    });
    async function checkpoint(force = false) {
        if (!force && Date.now() - lastCheckpoint < 1500) return;
        lastCheckpoint = Date.now();
        summary.queue = await store.taskCounts(runId);
        summary.heartbeat_at = new Date().toISOString();
        await query('UPDATE scrape_runs SET summary=$2::jsonb WHERE id=$1', [runId, JSON.stringify(summary)]);
    }
    async function issue(task,code,message) {
        const existing=await query('SELECT id FROM scrape_issues WHERE run_id=$1 AND task_id=$2 AND issue_code=$3 AND resolved_at IS NULL ORDER BY created_at DESC LIMIT 1',[runId,task.id,code]);
        if(existing.rows[0]) await query('UPDATE scrape_issues SET issue_message=$2,last_seen_at=NOW(),occurrence_count=occurrence_count+1 WHERE id=$1',[existing.rows[0].id,message]);
        else await query(`INSERT INTO scrape_issues(run_id,task_id,source_type,source_url,issue_code,issue_message,payload) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)`,[runId,task.id,task.kind,task.source_url,code,message,JSON.stringify({task_id:task.id,attempts:task.attempts})]);
    }
    async function cached(kind, url, load) {
        const cachedResult = await store.cacheGet(runId, kind, url);
        if (cachedResult && cachedResult.parser_version === PARSER_VERSION && (!['course','course_candidate'].includes(kind) || cachedResult.discovery_policy==='exact-search-v3')) { summary.cache_hits = (summary.cache_hits || 0) + 1; return cachedResult; }
        const result = {...await load(),parser_version:PARSER_VERSION};
        await store.cachePut(runId,kind,url,result);
        return result;
    }
    async function sourceIsCurrent(url, appliedAt) {
        const result = await query(`SELECT 1 FROM scrape_source_index i
            JOIN scrape_documents d ON d.source_url=i.source_url
            WHERE i.source_url=$1 AND i.seen_run_id=$2 AND i.source_modified_at IS NOT NULL
              AND i.source_modified_at<=LEAST(d.fetched_at,COALESCE($4::timestamptz,d.fetched_at))
              AND d.parser_version=$3 AND d.last_error IS NULL AND d.content_hash IS NOT NULL`, [url,runId,PARSER_VERSION,appliedAt || null]);
        return result.rowCount > 0;
    }

    async function courseIsCurrent(task, stem) {
        if (!await sourceIsCurrent(task.source_url)) return false;
        const result = await query(`SELECT 1 FROM courses c
            JOIN scrape_documents d ON d.source_url=$3
            JOIN scrape_fetch_cache previous ON previous.run_id=d.run_id AND previous.source_url=d.source_url AND previous.kind IN ('course','course_candidate')
            WHERE c.id=$1 AND previous.result->>'parser_version'=$4
              AND jsonb_array_length(previous.result->'exams')>0
              AND NOT EXISTS (
                SELECT 1 FROM scrape_source_index i
                WHERE i.seen_run_id=$2 AND i.stem=$5 AND NOT EXISTS (
                    SELECT 1 FROM exams e WHERE e.course_id=c.id AND e.source_url=i.source_url
                )
              )
              AND NOT EXISTS (
                SELECT 1 FROM exams e
                LEFT JOIN scrape_source_index i ON i.source_url=e.source_url AND i.seen_run_id=$2
                LEFT JOIN scrape_documents q ON q.source_url=e.source_url
                WHERE e.course_id=c.id AND (
                    COALESCE(e.question_count,0)=0 OR i.source_modified_at IS NULL
                    OR q.fetched_at IS NULL OR q.last_error IS NOT NULL OR q.parser_version IS DISTINCT FROM $4
                    OR i.source_modified_at>LEAST(q.fetched_at,e.updated_at)
                )
              )
              AND NOT EXISTS (
                SELECT 1 FROM jsonb_array_elements(previous.result->'exams') found
                WHERE NOT EXISTS (SELECT 1 FROM exams e WHERE e.course_id=c.id AND e.source_url=found->>'exam_url')
              ) LIMIT 1`, [task.payload.parent_id,runId,task.source_url,PARSER_VERSION,stem]);
        return result.rowCount > 0;
    }

    async function processTask(task) {
        const data = task.payload;
        if (task.kind === 'catalog') {
            const universities = discoverUniversities(summary.university_key === 'ALL' || !UNIVERSITY_SEED_CONFIG.some(u => u.key === summary.university_key)
                ? await http.fetchHtml(task.source_url) : null);
            for (const university of universities) {
                if (summary.university_key !== 'ALL' && summary.university_key !== university.key) continue;
                const universityId = await store.saveUniversity(university);
                await store.enqueue(runId,'university',university.baseUrl,{ ...university, parent_id: universityId },1);
            }
            // Sitemap discovers recently added exams not yet linked by course pages.
            await store.enqueue(runId,'sitemap',SOURCE_ORIGIN + '/sitemap.xml',{},2);
            summary.discovered_universities = universities.length;
            if (summary.university_key !== 'ALL' && !universities.some(u => u.key === summary.university_key)) throw Object.assign(new Error('Seçilen üniversite canlı katalogda bulunamadı.'), { permanent: true, code: 'UNIVERSITY_NOT_FOUND' });
        } else if (task.kind === 'university') {
            const html = await http.fetchHtml(task.source_url);
            const seeds = discoverDepartments(html,data);
            if (!seeds.length) throw Object.assign(new Error('Üniversite sayfasında bölüm bağlantısı bulunamadı.'), { code: 'UNIVERSITY_WITHOUT_DEPARTMENTS' });
            for (const seed of seeds) {
                const id = await store.saveDepartment(seed,data.parent_id);
                await store.enqueue(runId,'department',seed.department_url,{ ...seed, parent_id: id },3);
            }
        } else if (task.kind === 'sitemap') {
            const xml = await http.fetchHtml(task.source_url);
            const entries = sitemapEntries(xml);
            if (!entries.indexes.length && !entries.pages.length) throw Object.assign(new Error('Site haritası boş veya XML yerine farklı bir yanıt geldi; tamamlandı sayılmadı.'), { code: 'EMPTY_SITEMAP' });
            for (const url of entries.indexes) await store.enqueue(runId,'sitemap',url,{},2);
            const records = [...new Map(entries.pages.map(page => [page.url,{ url: page.url, stem: examStem(page.url), modified: page.modified }])).values()];
            for (let i=0; i<records.length; i+=200) {
                await query(`INSERT INTO scrape_source_index(source_url,stem,source_modified_at,seen_run_id)
                    SELECT x.url,x.stem,x.modified::timestamptz,$2::uuid FROM jsonb_to_recordset($1::jsonb) x(url text,stem text,modified text)
                    ON CONFLICT(source_url) DO UPDATE SET stem=EXCLUDED.stem,source_modified_at=EXCLUDED.source_modified_at,seen_run_id=EXCLUDED.seen_run_id`, [JSON.stringify(records.slice(i,i+200)),runId]);
            }
            summary.sitemap_pages = (summary.sitemap_pages || 0) + records.length;
            if (records.length) summary.index_version = (summary.index_version || 0) + 1;
        } else if (task.kind === 'department') {
            const html = await http.fetchHtml(task.source_url);
            const courses = discoverCourses(html,data);
            if (!courses.length) throw Object.assign(new Error('Bölüm sayfasındaki ders tablosu ayrıştırılamadı.'), { code: 'DEPARTMENT_WITHOUT_COURSES' });
            for (let i=0; i<courses.length; i++) {
                const course = courses[i];
                const id = await store.saveCourse(course,data.parent_id,i+1);
                await store.enqueue(runId,'course',course.course_url,{ ...course, parent_id: id, university_key: data.university_key, source_base_url: data.source_base_url },9);
            }
        } else if (task.kind === 'course') {
            if (!task.source_url) {
                const root=data.source_base_url || UNIVERSITY_SEED_CONFIG.find(u=>u.key===data.university_key)?.baseUrl;
                if(root){const pages=await query('SELECT source_url FROM scrape_source_index WHERE seen_run_id=$1 AND source_url LIKE $2',[runId,root+'%']);
                    const candidate=findCourseCandidate(data.course_name,root,pages.rows.map(r=>r.source_url));
                    if(candidate){task.source_url=candidate;data.course_url=candidate;data.require_title_identity=true;}
                }
            }
            if (!task.source_url) {
                task.warning='Ders kaynakta listeleniyor; kaynak henüz sınav bağlantısı yayımlamamış.';
                await issue(task,'SOURCE_NOT_LINKED',task.warning);
                return;
            }
            const stem = normalizeCourseStem(decodeURIComponent(new URL(task.source_url).pathname.split('/').filter(Boolean).pop()));
            if (summary.fast_update && !data.require_title_identity && await courseIsCurrent(task,stem)) {
                summary.unchanged_courses = (summary.unchanged_courses || 0) + 1;
                return;
            }
            const result = await cached(data.require_title_identity?'course_candidate':'course',task.source_url,async () => {
                const extra = await query('SELECT source_url FROM scrape_source_index WHERE stem=$1 AND seen_run_id=$2 ORDER BY source_modified_at DESC NULLS LAST',[stem,runId]);
                const parsed = await crawlCourseComplete(data,{ http, sitemapExams: extra.rows });
                return { ...parsed, index_version: summary.index_version || 0 };
            });
            if(data.require_title_identity){
                await query('UPDATE courses SET source_url=$2,updated_at=NOW() WHERE id=$1',[data.parent_id,task.source_url]);
                await query('UPDATE scrape_tasks SET source_url=$2,payload=$3::jsonb WHERE id=$1',[task.id,task.source_url,JSON.stringify(data)]);
            }
            if (!result.exams.length) {
                task.warning='Kaynağın ders sayfası işlendi; henüz eşleşen sınav bağlantısı bulunmuyor.';
                await issue(task,'COURSE_WITHOUT_EXAMS',task.warning);
            }
            for (const exam of result.exams) await store.enqueue(runId,'exam',exam.exam_url,{ ...exam, parent_id: data.parent_id, course_name: data.course_name, university_key: data.university_key },8);
        } else if (task.kind === 'exam') {
            if (summary.fast_update) {
                const existing = (await query('SELECT title,question_count,updated_at FROM exams WHERE course_id=$1 AND source_url=$2 AND is_active=true LIMIT 1',[data.parent_id,task.source_url])).rows[0];
                if (existing?.question_count > 0 && existing.title === data.title && await sourceIsCurrent(task.source_url,existing.updated_at)) {
                    summary.unchanged_exams = (summary.unchanged_exams || 0) + 1;
                    return;
                }
            }
            const examId = await store.saveExam(data.parent_id,data,{questions:[],complete:false,metadata_only:true});
            await store.enqueue(runId,'question',task.source_url,{...data,exam_id:examId},6);
            summary.imported_exams = (summary.imported_exams || 0) + 1;
        } else if (task.kind === 'question') {
            const result = await cached('exam',task.source_url,()=>crawlExamComplete(data,{ http }));
            await store.saveExam(data.parent_id,data,result);
            summary.imported_questions = (summary.imported_questions || 0) + result.questions.length;
            if (result.warnings?.length) {
                summary.warning_exams = (summary.warning_exams || 0) + 1;
                task.warning = result.warnings.join(' ');
                await issue(task,'IMPORTED_WITH_WARNINGS',task.warning);
            }
        } else throw Object.assign(new Error('Bilinmeyen tarama işi.'), { permanent: true, code: 'UNKNOWN_TASK' });
    }
    try {
        const resumeId = overrides.resumeRunId || process.env.SCRAPER_RESUME_RUN_ID;
        if (resumeId) {
            const existing = await query('SELECT * FROM scrape_runs WHERE id=$1',[resumeId]);
            if (!existing.rows[0]) throw new Error('Devam edilecek tarama bulunamadı.');
            runId = resumeId;
            summary = { ...existing.rows[0].summary, pause_reason: null, complete: false, resumed_at: new Date().toISOString() };
            await query(`UPDATE scrape_tasks SET status='pending',attempts=0,available_at=NOW(),updated_at=NOW()
                WHERE run_id=$1 AND status IN ('running','failed','unavailable')`,[runId]);
            await query("UPDATE scrape_runs SET status='running',finished_at=NULL,error_message=NULL WHERE id=$1",[runId]);
        } else {
            summary = { engine: 'durable-v2', mode: process.env.SCRAPER_MODE === 'full' ? 'full' : 'incremental', university_key: process.env.SCRAPER_UNIVERSITY_KEY || 'ALL', requests: 0, complete: false };
            summary.fast_update = summary.mode === 'incremental';
            const run = await query("INSERT INTO scrape_runs(source_name,mode,status,summary) VALUES('lolonolo',$1,'running',$2::jsonb) RETURNING id",[summary.mode,JSON.stringify(summary)]);
            runId = run.rows[0].id;
            await store.enqueue(runId,'catalog',SOURCE_ORIGIN+'/',{},0);
        }
        summary.parser_version=PARSER_VERSION;
        console.log(`[scraper] Kalıcı tarama başladı: ${runId}`);
        await checkpoint(true);
        heartbeat = setInterval(()=>checkpoint(true).catch(error=>console.error('[heartbeat]',error.message)),10000);
        while (!stopped) {
            if (getStopRequest()) { stop(); break; }
            if (process.env.NODE_ENV === 'production' && Date.now() >= nextDiskCheck) {
                const { bavail, bsize } = await statfs(__dirname);
                nextDiskCheck = Date.now() + 10_000;
                if (bavail * bsize < 2 * 1024 ** 3) {
                    summary.pause_reason = 'Diskte 2 GiB boş alanın altına inildi. Tarama duraklatıldı ve tamamlanan işler korundu.';
                    stop();
                    break;
                }
            }
            currentTask = await store.claim(runId,summary.active_course_id || null);
            if (!currentTask) {
                const counts = await store.taskCounts(runId);
                if (!counts.pending && !counts.running) {
                    // A retried sitemap may finish after some courses. Revisit those
                    // courses before declaring coverage complete; keep done exams.
                    const stale = await query(`UPDATE scrape_tasks t SET status='pending',attempts=0,available_at=NOW(),updated_at=NOW()
                        FROM scrape_fetch_cache c WHERE t.run_id=$1 AND t.kind='course' AND t.status='done'
                        AND c.run_id=t.run_id AND c.kind='course' AND c.source_url=t.source_url
                        AND COALESCE((c.result->>'index_version')::int,0)<$2 RETURNING t.id`,[runId,summary.index_version || 0]);
                    if (!stale.rowCount) break;
                    await query("DELETE FROM scrape_fetch_cache WHERE run_id=$1 AND kind='course' AND COALESCE((result->>'index_version')::int,0)<$2",[runId,summary.index_version || 0]);
                    summary.reindexed_courses = (summary.reindexed_courses || 0) + stale.rowCount;
                    continue;
                }
                await sleep(1000);
                continue;
            }
            if(['course','exam','question'].includes(currentTask.kind))summary.active_course_id=currentTask.payload.parent_id || '__unbound';
            summary.current = { kind: currentTask.kind, url: currentTask.source_url, label: currentTask.payload.course_name || currentTask.payload.department_name || currentTask.payload.title || currentTask.payload.name || currentTask.source_url };
            console.log(`[${currentTask.kind}] ${summary.current.label || 'Kaynak bağlantısı yok'}`);
            await checkpoint(true);
            try {
                await processTask(currentTask);
                consecutiveBrowserChecks = 0;
                await query("UPDATE scrape_tasks SET status='done',last_error=$2,updated_at=NOW() WHERE id=$1",[currentTask.id,currentTask.warning || null]);
                if(currentTask.kind!=='exam') await query("UPDATE scrape_issues SET resolved_at=NOW() WHERE resolved_at IS NULL AND (task_id=$1 OR (run_id=$3 AND source_url=$4 AND source_type IN ('exam','question'))) AND (task_id IS DISTINCT FROM $1 OR issue_code<>ALL($2::text[]))",[currentTask.id,currentTask.warning?['IMPORTED_WITH_WARNINGS','SOURCE_NOT_LINKED','COURSE_WITHOUT_EXAMS']:[],runId,currentTask.source_url]);
            } catch (error) {
                if (stopped || controller.signal.aborted) {
                    await query("UPDATE scrape_tasks SET status='pending',attempts=GREATEST(attempts-1,0),updated_at=NOW() WHERE id=$1",[currentTask.id]);
                    break;
                }
                const statusCode = Number(error.response?.status || 0);
                const classified=classifyError(error);
                if (classified.pause || error.code==='SOURCE_STORAGE_ERROR') {
                    summary.pause_reason = classified.message;
                    await query("UPDATE scrape_tasks SET status='pending',attempts=GREATEST(attempts-1,0),last_error=$2,updated_at=NOW() WHERE id=$1",[currentTask.id,summary.pause_reason]);
                    await issue(currentTask,classified.code,summary.pause_reason);
                    if (classified.code === 'SOURCE_BROWSER_CHECK' && consecutiveBrowserChecks < browserCheckDelays.length) {
                        const retryAfter = error.response?.headers?.['retry-after'];
                        const retryAfterMs = /^\d+$/.test(retryAfter || '')
                            ? Number(retryAfter) * 1000
                            : Math.max(0, Date.parse(retryAfter) - Date.now()) || 0;
                        const delay = Math.max(browserCheckDelays[consecutiveBrowserChecks++], retryAfterMs);
                        summary.source_retry_at = new Date(Date.now() + delay).toISOString();
                        summary.current.label = 'Kaynak doğrulaması nedeniyle bekleniyor';
                        await checkpoint(true);
                        await sleep(delay, controller.signal).catch(error => {
                            if (!controller.signal.aborted) throw error;
                        });
                        delete summary.source_retry_at;
                        if (stopped) break;
                        summary.pause_reason = null;
                        currentTask = null;
                        continue;
                    }
                    stopped = true;
                    break;
                }
                const unavailable = error.permanent || [401,403,404,410].includes(statusCode);
                const retry = !unavailable && currentTask.attempts < 3;
                const status = retry ? 'pending' : unavailable ? 'unavailable' : 'failed';
                await query("UPDATE scrape_tasks SET status=$2,last_error=$3,available_at=NOW()+INTERVAL '20 seconds',updated_at=NOW() WHERE id=$1",[currentTask.id,status,classified.code+': '+classified.message]);
                if (!retry) await issue(currentTask,classified.code,classified.message);
                console.error(`[${status}] ${currentTask.source_url || summary.current.label}: ${error.message}`);
            }
            currentTask = null;
            processed++;
            await checkpoint(true);
            if (overrides.taskLimit && processed>=overrides.taskLimit) { stopped=true; break; }
        }
        clearInterval(heartbeat);
        heartbeat = null;
        const counts = await store.taskCounts(runId);
        const totals = await query(`SELECT (SELECT COUNT(*) FROM universities)::int universities,(SELECT COUNT(*) FROM departments)::int departments,
            (SELECT COUNT(*) FROM courses)::int courses,(SELECT COUNT(*) FROM exams)::int exams,(SELECT COUNT(*) FROM questions)::int questions`);
        Object.assign(summary,totals.rows[0]);
        summary.complete = !stopped && !counts.failed && !counts.unavailable && !counts.pending && !counts.running;
        summary.current = null;
        await checkpoint(true);
        const status = stopped ? 'cancelled' : summary.complete ? 'success' : 'error';
        await query('UPDATE scrape_runs SET status=$2,finished_at=NOW(),error_message=$3,summary=$4::jsonb WHERE id=$1',
            [runId,status,stopped?(summary.pause_reason || 'Tarama duraklatıldı; tamamlanan işler korunuyor.'):summary.complete?null:`${counts.failed} hatalı, ${counts.unavailable} erişilemeyen/bağlantısız iş var.`,JSON.stringify(summary)]);
        console.log(JSON.stringify({ runId,status,summary }));
        return { runId,status,summary };
    } catch (error) {
        if (runId) await query("UPDATE scrape_runs SET status='error',finished_at=NOW(),error_message=$2 WHERE id=$1",[runId,error.message]).catch(()=>{});
        throw error;
    } finally {
        clearInterval(heartbeat);
        process.off('SIGINT',stop);
        process.off('SIGTERM',stop);
        clearStopRequest();
        if (getJobState()?.pid===process.pid) clearJobState();
        await lock.query('SELECT pg_advisory_unlock(91826473)').catch(()=>{});
        lock.release();
    }
}

if (require.main === module) runScraperQueue().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>closePool());
module.exports = { runScraperQueue };
