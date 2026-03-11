const { loadCanonicalSeeds, crawlDepartment, crawlCourse, crawlExam, hashText } = require('../scraper/lolonolo-crawler');
const { buildDepartmentSeeds } = require('../scraper/pdf-seeds');
const { UNIVERSITY_SEED_CONFIG } = require('../scraper/constants');
const { normalizeAcademicYear } = require('../scraper/normalize');
const { migrateV2, query, closePool } = require('../db-v2');

async function withTimeout(label, ms, task) {
    let timer = null;
    try {
        return await Promise.race([
            task(),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
            })
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

async function createRun(mode, sourceName) {
    const result = await query(`
        INSERT INTO scrape_runs (source_name, mode, status, started_at, summary)
        VALUES ($1, $2, 'running', NOW(), '{}'::jsonb)
        RETURNING id
    `, [sourceName, mode]);
    return result.rows[0].id;
}

async function updateRun(runId, status, summary, errorMessage = null) {
    await query(`
        UPDATE scrape_runs
        SET status = $2::varchar,
            summary = $3::jsonb,
            error_message = $4::text,
            finished_at = CASE WHEN $2::varchar = 'running' THEN NULL ELSE NOW() END
        WHERE id = $1
    `, [runId, status, JSON.stringify(summary || {}), errorMessage]);
}

async function writeIssue(runId, sourceType, sourceUrl, issueCode, issueMessage, payload = {}) {
    await query(`
        INSERT INTO scrape_issues (run_id, source_type, source_url, issue_code, issue_message, payload)
        VALUES ($1, $2, $3, $4, $5, $6::jsonb)
    `, [runId, sourceType, sourceUrl || null, issueCode, issueMessage, JSON.stringify(payload || {})]).catch(() => { });
}

async function rebuildSeedsIfNeeded() {
    if (String(process.env.SCRAPER_REBUILD_SEEDS || '').toLowerCase() !== 'true') return;
    await buildDepartmentSeeds();
}

async function upsertUniversity(seed) {
    const source = UNIVERSITY_SEED_CONFIG.find((item) => item.key === seed.university_key);
    const existing = await query(`
        SELECT id
        FROM universities
        WHERE key = $1 OR name = $2
        ORDER BY CASE WHEN key = $1 THEN 0 ELSE 1 END
        LIMIT 1
    `, [seed.university_key, seed.university_name]);

    if (existing.rows.length > 0) {
        const result = await query(`
            UPDATE universities
            SET key = $1,
                name = $2,
                source_base_url = $3,
                is_active = true,
                updated_at = NOW()
            WHERE id = $4
            RETURNING id
        `, [seed.university_key, seed.university_name, source?.baseUrl || null, existing.rows[0].id]);
        return result.rows[0].id;
    }

    const result = await query(`
        INSERT INTO universities (key, name, source_base_url, is_active, updated_at)
        VALUES ($1, $2, $3, true, NOW())
        RETURNING id
    `, [seed.university_key, seed.university_name, source?.baseUrl || null]);

    return result.rows[0].id;
}

async function upsertDepartment(universityId, department) {
    const result = await query(`
        INSERT INTO departments (university_id, name, slug, source_url, source_hash, is_active, updated_at)
        VALUES ($1, $2, $3, $4, $5, true, NOW())
        ON CONFLICT (university_id, source_url)
        DO UPDATE SET
            name = EXCLUDED.name,
            slug = EXCLUDED.slug,
            source_hash = EXCLUDED.source_hash,
            is_active = true,
            updated_at = NOW()
        RETURNING id
    `, [
        universityId,
        department.department_name,
        department.department_slug,
        department.department_url,
        hashText(`${department.university_key}|${department.department_name}|${department.department_url}`)
    ]);

    return result.rows[0].id;
}

async function upsertCourse(departmentId, course, displayOrder) {
    const result = await query(`
        INSERT INTO courses (
            department_id, name, slug, source_url, source_hash,
            year_number, semester, year_label, display_order, is_active, updated_at
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,NOW())
        ON CONFLICT (department_id, name, year_number, semester)
        DO UPDATE SET
            slug = EXCLUDED.slug,
            source_url = EXCLUDED.source_url,
            source_hash = EXCLUDED.source_hash,
            year_label = EXCLUDED.year_label,
            display_order = EXCLUDED.display_order,
            is_active = true,
            updated_at = NOW()
        RETURNING id
    `, [
        departmentId,
        course.course_name,
        course.course_slug,
        course.course_url,
        hashText(`${course.course_url}|${course.course_name}|${course.year_label}`),
        course.year_number,
        course.semester,
        course.year_label,
        displayOrder
    ]);

    return result.rows[0].id;
}

async function getExistingExam(courseId, exam) {
    const result = await query(`
        SELECT id, source_hash, question_count
        FROM exams
        WHERE course_id = $1 AND title = $2
        LIMIT 1
    `, [courseId, exam.title]);
    return result.rows[0] || null;
}

async function upsertExam(courseId, exam) {
    const year = normalizeAcademicYear(exam.title) || normalizeAcademicYear(exam.exam_name);
    const result = await query(`
        INSERT INTO exams (
            course_id, title, exam_year_label, exam_year_start, exam_year_end,
            exam_type, source_url, source_hash, question_count, is_active, updated_at
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,true,NOW())
        ON CONFLICT (course_id, title)
        DO UPDATE SET
            exam_year_label = EXCLUDED.exam_year_label,
            exam_year_start = EXCLUDED.exam_year_start,
            exam_year_end = EXCLUDED.exam_year_end,
            exam_type = EXCLUDED.exam_type,
            source_url = EXCLUDED.source_url,
            source_hash = EXCLUDED.source_hash,
            is_active = true,
            updated_at = NOW()
        RETURNING id
    `, [
        courseId,
        exam.title,
        exam.exam_year_label,
        year?.exam_year_start || null,
        year?.exam_year_end || null,
        exam.exam_type,
        exam.exam_url,
        hashText(`${exam.exam_url}|${exam.title}`)
    ]);

    return result.rows[0].id;
}

async function upsertQuestion(examId, question) {
    await query(`
        INSERT INTO questions (
            exam_id, question_no, question_text, options, option_a, option_b, option_c, option_d, option_e,
            correct_option, source_hash, updated_at
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW())
        ON CONFLICT (exam_id, source_hash)
        DO UPDATE SET
            question_no = EXCLUDED.question_no,
            question_text = EXCLUDED.question_text,
            options = EXCLUDED.options,
            option_a = EXCLUDED.option_a,
            option_b = EXCLUDED.option_b,
            option_c = EXCLUDED.option_c,
            option_d = EXCLUDED.option_d,
            option_e = EXCLUDED.option_e,
            correct_option = EXCLUDED.correct_option,
            updated_at = NOW()
    `, [
        examId,
        question.question_no,
        question.question_text,
        JSON.stringify([
            question.option_a,
            question.option_b,
            question.option_c,
            question.option_d,
            question.option_e
        ]),
        question.option_a,
        question.option_b,
        question.option_c,
        question.option_d,
        question.option_e,
        question.correct_option,
        question.source_hash
    ]);
}

function buildOptions() {
    return {
        mode: process.env.SCRAPER_MODE || 'incremental',
        universityKey: process.env.SCRAPER_UNIVERSITY_KEY || 'ALL',
        seedLimit: Number(process.env.SEED_LIMIT || 0),
        courseLimit: Number(process.env.COURSE_LIMIT || 0),
        examLimit: Number(process.env.EXAM_LIMIT || 0),
        forceExams: String(process.env.SCRAPER_FORCE_EXAMS || '').toLowerCase() === 'true',
        departmentTimeoutMs: Number(process.env.SCRAPER_DEPARTMENT_TIMEOUT_MS || 45000),
        courseTimeoutMs: Number(process.env.SCRAPER_COURSE_TIMEOUT_MS || 45000),
        examTimeoutMs: Number(process.env.SCRAPER_EXAM_TIMEOUT_MS || 45000)
    };
}

async function runScraperImport() {
    const options = buildOptions();
    const summary = {
        universities: 0,
        departments: 0,
        courses: 0,
        exams: 0,
        questions: 0,
        skipped_exams: 0,
        issues: 0,
        mode: options.mode,
        university_key: options.universityKey
    };

    await migrateV2();
    await rebuildSeedsIfNeeded();

    const runId = await createRun(options.mode, 'lolonolo');

    try {
        let seeds = loadCanonicalSeeds();
        if (options.universityKey !== 'ALL') {
            seeds = seeds.filter((seed) => seed.university_key === options.universityKey);
        }
        if (options.seedLimit > 0) seeds = seeds.slice(0, options.seedLimit);

        for (const seed of seeds) {
            console.log(`[scraper] university -> ${seed.university_name}`);
            const universityId = await upsertUniversity(seed);
            summary.universities += 1;

            const departmentResult = await withTimeout(
                `Department crawl ${seed.department_url}`,
                options.departmentTimeoutMs,
                () => crawlDepartment(seed, { retries: 1, retryDelayMs: 500 })
            );
            const departmentId = await upsertDepartment(universityId, departmentResult.department);
            summary.departments += 1;
            console.log(`[scraper] department -> ${departmentResult.department.department_name}: ${departmentResult.courses.length} course(s)`);

            const courses = options.courseLimit > 0 ? departmentResult.courses.slice(0, options.courseLimit) : departmentResult.courses;
            for (let index = 0; index < courses.length; index += 1) {
                const course = courses[index];
                const courseId = await upsertCourse(departmentId, course, index + 1);
                summary.courses += 1;

                let courseResult;
                try {
                    courseResult = await withTimeout(
                        `Course crawl ${course.course_url}`,
                        options.courseTimeoutMs,
                        () => crawlCourse(course, { retries: 1, retryDelayMs: 500 })
                    );
                } catch (err) {
                    summary.issues += 1;
                    await writeIssue(runId, 'course', course.course_url, err.code || 'COURSE_CRAWL_ERROR', err.message, {
                        course_name: course.course_name,
                        course_url: course.course_url
                    });
                    console.error(`[scraper] course error -> ${course.course_name}: ${err.message}`);
                    await updateRun(runId, 'running', summary);
                    continue;
                }
                const exams = options.examLimit > 0 ? courseResult.exams.slice(0, options.examLimit) : courseResult.exams;
                console.log(`[scraper] course -> ${course.course_name}: ${exams.length} exam(s)`);

                for (let examIndex = 0; examIndex < exams.length; examIndex += 1) {
                    const exam = exams[examIndex];
                    console.log(`[scraper] exam -> ${course.course_name} [${examIndex + 1}/${exams.length}]: ${exam.title}`);
                    const existingExam = await getExistingExam(courseId, exam);
                    const incomingHash = hashText(`${exam.exam_url}|${exam.title}`);
                    const shouldSkipExam = options.mode === 'incremental'
                        && !options.forceExams
                        && existingExam
                        && existingExam.source_hash === incomingHash
                        && Number(existingExam.question_count || 0) > 0;

                    const examId = await upsertExam(courseId, exam);
                    summary.exams += 1;

                    if (shouldSkipExam) {
                        summary.skipped_exams += 1;
                        console.log(`[scraper] exam skipped -> ${exam.title}`);
                        continue;
                    }

                    let examResult;
                    try {
                        examResult = await withTimeout(
                            `Exam crawl ${exam.exam_url}`,
                            options.examTimeoutMs,
                            () => crawlExam(exam, { retries: 1, retryDelayMs: 500 })
                        );
                    } catch (err) {
                        summary.issues += 1;
                        await writeIssue(runId, 'exam', exam.exam_url, err.code || 'EXAM_CRAWL_ERROR', err.message, {
                            course_name: course.course_name,
                            exam_title: exam.title,
                            exam_url: exam.exam_url
                        });
                        console.error(`[scraper] exam error -> ${exam.title}: ${err.message}`);
                        await updateRun(runId, 'running', summary);
                        continue;
                    }

                    for (const question of examResult.questions) {
                        await upsertQuestion(examId, question);
                        summary.questions += 1;
                    }

                    await query(
                        'UPDATE exams SET question_count = (SELECT COUNT(*)::int FROM questions WHERE exam_id = $1), updated_at = NOW() WHERE id = $1',
                        [examId]
                    );
                    console.log(`[scraper] exam done -> ${exam.title}: ${examResult.questions.length} question(s)`);
                }

                console.log(`[scraper] course done -> ${course.course_name}: totals exams=${summary.exams}, questions=${summary.questions}`);

                await updateRun(runId, 'running', summary);
            }
        }

        await updateRun(runId, 'success', summary);
        console.log(JSON.stringify(summary, null, 2));
        return { runId, summary };
    } catch (err) {
        summary.issues += 1;
        await writeIssue(runId, 'scraper', null, err.code || 'SCRAPER_ERROR', err.message, { stack: err.stack });
        await updateRun(runId, 'error', summary, err.message);
        throw err;
    }
}

if (require.main === module) {
    runScraperImport()
        .catch((err) => {
            console.error(err);
            process.exitCode = 1;
        })
        .finally(async () => {
            await closePool().catch(() => {});
        });
}

module.exports = {
    runScraperImport
};
