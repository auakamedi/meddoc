const { query, pool } = require('../db-v2');
const {randomUUID}=require('node:crypto');
const { hashText } = require('./lolonolo-crawler');
const { slugify, normalizeAcademicYear } = require('./normalize');

async function enqueue(runId, kind, url, payload = {}, priority = 10) {
    const identity = `${payload.parent_id || ''}|${url || payload.course_name || ''}|${payload.year_number || ''}|${payload.semester || ''}`;
    await query(`INSERT INTO scrape_tasks(run_id,kind,task_key,source_url,payload,priority)
        VALUES($1,$2,$3,$4,$5::jsonb,$6) ON CONFLICT(run_id,kind,task_key) DO NOTHING`,
    [runId, kind, hashText(identity), url, JSON.stringify(payload), priority]);
}

function taskStage(kind) {
    return "CASE " + kind + " WHEN 'catalog' THEN 0 WHEN 'university' THEN 1 WHEN 'sitemap' THEN 2 WHEN 'department' THEN 3 WHEN 'course' THEN 4 WHEN 'exam' THEN 4 WHEN 'question' THEN 4 ELSE 7 END";
}
async function claim(runId, preferredCourse = null) {
    const result = await query(`WITH phase AS (
        SELECT MIN(${taskStage('kind')}) stage FROM scrape_tasks WHERE run_id=$1 AND status IN ('pending','running')
    ), preferred AS (
        SELECT $2::text branch WHERE $2::text IS NOT NULL AND EXISTS (
            SELECT 1 FROM scrape_tasks t WHERE t.run_id=$1 AND t.status IN ('pending','running') AND t.kind IN ('course','exam','question') AND COALESCE(t.payload->>'parent_id','__unbound')=$2
        )
    ), active_branches AS (
        SELECT COALESCE(payload->>'parent_id','__unbound') branch,
            BOOL_OR(kind='exam' AND status='pending') has_pending_exam
        FROM scrape_tasks
        WHERE run_id=$1 AND status IN ('pending','running') AND kind IN ('course','exam','question')
          AND (SELECT stage FROM phase)=4 AND NOT EXISTS(SELECT 1 FROM preferred)
        GROUP BY 1
    ), selected_branch AS (
        SELECT branch FROM preferred
        UNION ALL
        (SELECT a.branch FROM active_branches a
         JOIN scrape_tasks c ON c.run_id=$1 AND c.kind='course'
           AND COALESCE(c.payload->>'parent_id','__unbound')=a.branch
         ORDER BY CASE
             WHEN a.has_pending_exam AND NOT EXISTS(
                 SELECT 1 FROM exams e WHERE e.course_id=CASE
                     WHEN a.branch ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN a.branch::uuid END
                     AND e.question_count>0
             ) THEN 0
             WHEN a.has_pending_exam THEN 1
             WHEN c.status='pending' THEN 2 ELSE 3 END,c.id LIMIT 1)
    ), leaf_stage AS (
        SELECT MIN(CASE z.kind WHEN 'course' THEN 0 WHEN 'exam' THEN 1 WHEN 'question' THEN 2 ELSE 3 END) rank
        FROM scrape_tasks z WHERE z.run_id=$1 AND z.status IN ('pending','running') AND COALESCE(z.payload->>'parent_id','__unbound')=COALESCE((SELECT branch FROM selected_branch LIMIT 1),(SELECT COALESCE(x.payload->>'parent_id','__unbound') FROM scrape_tasks x WHERE x.run_id=$1 AND x.status IN ('pending','running') ORDER BY x.id LIMIT 1))
    ), candidate AS (
        SELECT t.id FROM scrape_tasks t CROSS JOIN phase
        WHERE t.run_id=$1 AND t.status='pending' AND t.available_at<=NOW() AND ${taskStage('t.kind')}=phase.stage
        AND (phase.stage<4 OR COALESCE(t.payload->>'parent_id','__unbound')=COALESCE((SELECT branch FROM selected_branch LIMIT 1),(SELECT COALESCE(x.payload->>'parent_id','__unbound') FROM scrape_tasks x WHERE x.run_id=$1 AND x.status IN ('pending','running') ORDER BY x.id LIMIT 1)))
        AND (phase.stage<4 OR CASE t.kind WHEN 'course' THEN 0 WHEN 'exam' THEN 1 WHEN 'question' THEN 2 ELSE 3 END=(SELECT rank FROM leaf_stage))
        ORDER BY CASE t.kind WHEN 'course' THEN 0 WHEN 'exam' THEN 1 WHEN 'question' THEN 2 ELSE 0 END,t.priority,t.id FOR UPDATE OF t SKIP LOCKED LIMIT 1
    ) UPDATE scrape_tasks SET status='running',attempts=attempts+1,updated_at=NOW()
      WHERE id=(SELECT id FROM candidate) RETURNING *`,[runId,preferredCourse]);
    return result.rows[0] || null;
}

async function taskCounts(runId) {
    const { rows } = await query(`SELECT kind,status,COUNT(*)::int count FROM scrape_tasks WHERE run_id=$1 GROUP BY kind,status`, [runId]);
    const counts = { total: 0, done: 0, pending: 0, running: 0, failed: 0, unavailable: 0, by_kind: {} };
    for (const row of rows) {
        counts.total += row.count;
        counts[row.status] = (counts[row.status] || 0) + row.count;
        const type = counts.by_kind[row.kind] ||= { total: 0, done: 0, pending: 0, failed: 0, unavailable: 0, running: 0 };
        type.total += row.count;
        type[row.status] = row.count;
    }
    return counts;
}

async function cacheGet(runId, kind, url) {
    const r = await query('SELECT result FROM scrape_fetch_cache WHERE run_id=$1 AND kind=$2 AND source_url=$3', [runId, kind, url]);
    return r.rows[0]?.result || null;
}

async function cachePut(runId, kind, url, result) {
    await query(`INSERT INTO scrape_fetch_cache(run_id,kind,source_url,result) VALUES($1,$2,$3,$4::jsonb)
        ON CONFLICT(run_id,kind,source_url) DO UPDATE SET result=EXCLUDED.result`, [runId, kind, url, JSON.stringify(result)]);
}

async function saveUniversity(university) {
    const r = await query(`INSERT INTO universities(key,name,source_base_url,is_active,updated_at) VALUES($1,$2,$3,true,NOW())
        ON CONFLICT(key) DO UPDATE SET name=EXCLUDED.name,source_base_url=EXCLUDED.source_base_url,is_active=true,updated_at=NOW() RETURNING id`,
    [university.key, university.name.slice(0,255), university.baseUrl]);
    return r.rows[0].id;
}

async function saveDepartment(seed, universityId) {
    if (seed.reassign_university && /\/iuc-auzem-[^/]+\/$/.test(new URL(seed.department_url).pathname)) {
        const moved = await query(`UPDATE departments SET university_id=$1,name=$3,slug=$4,updated_at=NOW()
            WHERE id=(SELECT id FROM departments WHERE source_url=$2 ORDER BY (university_id=$1) DESC LIMIT 1) RETURNING id`,
        [universityId,seed.department_url,seed.department_name.slice(0,255),slugify(seed.department_name).slice(0,255)]);
        if (moved.rows[0]) return moved.rows[0].id;
    }
    const r = await query(`INSERT INTO departments(university_id,name,slug,source_url,source_hash,is_active,updated_at)
        VALUES($1,$2,$3,$4,$5,true,NOW()) ON CONFLICT(university_id,source_url)
        DO UPDATE SET name=EXCLUDED.name,slug=EXCLUDED.slug,is_active=true,updated_at=NOW() RETURNING id`,
    [universityId, seed.department_name.slice(0,255), slugify(seed.department_name).slice(0,255), seed.department_url, hashText(seed.department_url)]);
    return r.rows[0].id;
}

async function saveCourse(course, departmentId, order) {
    const r = await query(`INSERT INTO courses(department_id,name,slug,source_url,source_hash,year_number,semester,year_label,display_order,is_active,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,true,NOW()) ON CONFLICT(department_id,name,year_number,semester)
        DO UPDATE SET source_url=EXCLUDED.source_url,slug=EXCLUDED.slug,is_active=true,updated_at=NOW() RETURNING id`,
    [departmentId, course.course_name.slice(0,255), course.course_slug.slice(0,255), course.course_url, hashText(JSON.stringify(course)), course.year_number, course.semester, course.year_label, order]);
    return r.rows[0].id;
}

async function saveExam(courseId, exam, result) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // Use source URL before title so label edits do not duplicate exams.
        const existing = await client.query('SELECT id,question_count FROM exams WHERE course_id=$1 AND source_url=$2 ORDER BY (source_url=$2) DESC LIMIT 1 FOR UPDATE', [courseId, exam.exam_url]);
        if (new Set(result.questions.map(q=>q.question_no)).size !== result.questions.length) throw new Error('Soru numaraları çakışıyor.');
        let title = exam.title.slice(0,255);
        const collision = await client.query('SELECT id FROM exams WHERE course_id=$1 AND title=$2 AND source_url IS DISTINCT FROM $3',[courseId,title,exam.exam_url]);
        if (collision.rowCount) title = title.slice(0,240) + ' [' + hashText(exam.exam_url).slice(0,8) + ']';
        const year = normalizeAcademicYear(exam.exam_year_label) || normalizeAcademicYear(exam.title);
        const values = [courseId, title, exam.exam_year_label.slice(0,50), year?.exam_year_start || null, year?.exam_year_end || null, exam.exam_type, exam.exam_url, hashText(JSON.stringify(result.questions))];
        let examId = existing.rows[0]?.id;
        if (examId) {
            await client.query(`UPDATE exams SET course_id=$1,title=$2,exam_year_label=$3,exam_year_start=$4,exam_year_end=$5,exam_type=$6,source_url=$7,source_hash=CASE WHEN $10::boolean THEN source_hash ELSE $8 END,is_active=true,updated_at=NOW() WHERE id=$9`, [...values, examId,result.metadata_only===true]);
        } else {
            const inserted = await client.query(`INSERT INTO exams(course_id,title,exam_year_label,exam_year_start,exam_year_end,exam_type,source_url,source_hash,question_count,is_active)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,0,true) RETURNING id`, values);
            examId = inserted.rows[0].id;
        }
        const previous=(await client.query('SELECT * FROM questions WHERE exam_id=$1 FOR UPDATE',[examId])).rows;
        const remaining=new Set(previous);
        const sourceKey=q=>q.source_content?.source_question_id || null;
        const contentKey=q=>hashText(JSON.stringify([q.question_text,q.option_a,q.option_b,q.option_c,q.option_d,q.option_e]));
        const planned=result.questions.map(q=>{
            const key=sourceKey(q);
            let match=key ? previous.find(old=>remaining.has(old)&&sourceKey(old)===key) : null;
            if(!match){const candidates=previous.filter(old=>remaining.has(old)&&(!sourceKey(old)||!key)&&contentKey(old)===contentKey(q));if(candidates.length===1)match=candidates[0];}
            if(!match)match=previous.find(old=>remaining.has(old)&&!sourceKey(old)&&old.question_no===q.question_no);
            if(match)remaining.delete(match);
            return {q,id:match?.id||randomUUID()};
        });
        // Free ordinal slots before reordering; source IDs, not positions, preserve history.
        if(planned.length)await client.query('UPDATE questions SET question_no=NULL WHERE exam_id=$1',[examId]);
        for (const {q,id} of planned) {
            const options=q.source_content?.choices?.map(choice=>choice.text) || [q.option_a,q.option_b,q.option_c,q.option_d,q.option_e].filter(v=>v!=null);
            await client.query(`INSERT INTO questions(id,exam_id,question_no,question_text,options,option_a,option_b,option_c,option_d,option_e,correct_option,source_hash,source_content,updated_at)
                VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,NOW()) ON CONFLICT(id)
                DO UPDATE SET question_no=EXCLUDED.question_no,question_text=EXCLUDED.question_text,options=EXCLUDED.options,option_a=EXCLUDED.option_a,option_b=EXCLUDED.option_b,
                option_c=EXCLUDED.option_c,option_d=EXCLUDED.option_d,option_e=EXCLUDED.option_e,correct_option=CASE WHEN questions.admin_answer_corrected_at IS NOT NULL
                    AND questions.question_text=EXCLUDED.question_text AND questions.options=EXCLUDED.options
                    AND questions.source_content->'choices' IS NOT DISTINCT FROM EXCLUDED.source_content->'choices'
                    AND questions.source_content->'media' IS NOT DISTINCT FROM EXCLUDED.source_content->'media'
                    THEN questions.correct_option ELSE EXCLUDED.correct_option END,
                admin_answer_corrected_at=CASE WHEN questions.question_text=EXCLUDED.question_text AND questions.options=EXCLUDED.options
                    AND questions.source_content->'choices' IS NOT DISTINCT FROM EXCLUDED.source_content->'choices'
                    AND questions.source_content->'media' IS NOT DISTINCT FROM EXCLUDED.source_content->'media'
                    THEN questions.admin_answer_corrected_at END,source_hash=EXCLUDED.source_hash,source_content=EXCLUDED.source_content,updated_at=NOW()`,
            [id,examId,q.question_no,q.question_text,JSON.stringify(options),q.option_a,q.option_b,q.option_c,q.option_d,q.option_e,q.correct_option,hashText(JSON.stringify(q)),JSON.stringify(q.source_content||null)]);
        }
        if(planned.length){
            const used=new Set(result.questions.map(q=>q.question_no));let tail=Math.max(0,...used,...previous.map(q=>q.question_no||0));
            for(const old of remaining){let number=old.question_no;if(!number||used.has(number))number=++tail;used.add(number);
                await client.query(`UPDATE questions SET question_no=$2,source_content=CASE WHEN jsonb_typeof(source_content)='object' THEN source_content ELSE '{}'::jsonb END||'{"retained_from_previous_source":true}'::jsonb WHERE id=$1`,[old.id,number]);}
        }
        if(!planned.length && !result.metadata_only && previous.length){
            await client.query(`UPDATE questions SET source_content=CASE WHEN jsonb_typeof(source_content)='object' THEN source_content ELSE '{}'::jsonb END||'{"retained_from_previous_source":true}'::jsonb WHERE exam_id=$1`,[examId]);
        }
        await client.query('UPDATE exams SET question_count=(SELECT COUNT(*) FROM questions WHERE exam_id=$1),updated_at=NOW() WHERE id=$1', [examId]);
        await client.query('COMMIT');
        return examId;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally { client.release(); }
}

module.exports = { enqueue, claim, taskCounts, cacheGet, cachePut, saveUniversity, saveDepartment, saveCourse, saveExam };
