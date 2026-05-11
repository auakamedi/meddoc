const { loadCanonicalSeeds, crawlDepartment, crawlCourse, crawlExam, hashText } = require('../scraper/lolonolo-crawler');
const { buildDepartmentSeeds } = require('../scraper/pdf-seeds');
const { UNIVERSITY_SEED_CONFIG } = require('../scraper/constants');
const { normalizeAcademicYear } = require('../scraper/normalize');
const { migrateV2, query, closePool } = require('../db-v2');
const { getStopRequest, clearStopRequest } = require('../scraper/admin-runner');
const MIN_VALID_EXAM_QUESTIONS = 3;

function fitVarchar(value, maxLength, fallback = '') {
    const text = String(value ?? fallback ?? '').trim();
    if (text.length <= maxLength) return text;
    return text.slice(0, maxLength).trim();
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

function createCancelledError(reason = 'Admin panelden durduruldu.') {
    const error = new Error(reason);
    error.code = 'SCRAPER_CANCELLED';
    return error;
}

function isStopRequested() {
    return Boolean(getStopRequest());
}

function assertNotCancelled() {
    if (isStopRequested()) {
        throw createCancelledError();
    }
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
    const universityName = fitVarchar(seed.university_name, 255, 'Universite');
    const result = await query(`
        INSERT INTO universities (key, name, source_base_url, is_active, updated_at)
        VALUES ($1, $2, $3, true, NOW())
        ON CONFLICT (key)
        DO UPDATE SET
            name = EXCLUDED.name,
            source_base_url = EXCLUDED.source_base_url,
            is_active = true,
            updated_at = NOW()
        RETURNING id
    `, [seed.university_key, universityName, source?.baseUrl || null]);

    return result.rows[0].id;
}

async function upsertDepartment(universityId, department) {
    const departmentName = fitVarchar(department.department_name, 255, 'Bolum');
    const departmentSlug = fitVarchar(department.department_slug, 255, 'bolum');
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
        departmentName,
        departmentSlug,
        department.department_url,
        hashText(`${department.university_key}|${departmentName}|${department.department_url}`)
    ]);

    return result.rows[0].id;
}

async function upsertCourse(departmentId, course, displayOrder) {
    const courseName = fitVarchar(course.course_name, 255, 'Ders');
    const courseSlug = fitVarchar(course.course_slug, 255, 'ders');
    const yearLabel = fitVarchar(course.year_label, 100, 'Yil');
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
        courseName,
        courseSlug,
        course.course_url,
        hashText(`${course.course_url}|${courseName}|${yearLabel}`),
        course.year_number,
        course.semester,
        yearLabel,
        displayOrder
    ]);

    return result.rows[0].id;
}

async function mergeExamRows(targetExamId, sourceExamId) {
    if (!targetExamId || !sourceExamId || targetExamId === sourceExamId) return;

    const sourceQuestions = await query(`
        SELECT question_no, question_text, option_a, option_b, option_c, option_d, option_e, correct_option, source_hash
        FROM questions
        WHERE exam_id = $1
        ORDER BY question_no NULLS LAST, created_at ASC, id ASC
    `, [sourceExamId]);

    for (const question of sourceQuestions.rows) {
        await upsertQuestion(targetExamId, question);
    }

    await query('DELETE FROM questions WHERE exam_id = $1', [sourceExamId]);
    await query('DELETE FROM exams WHERE id = $1', [sourceExamId]);
}

async function getExistingExam(courseId, exam) {
    const examTitle = fitVarchar(exam.title, 255, 'Sinav');
    const result = await query(`
        SELECT id, source_hash, question_count, source_url, title
        FROM exams
        WHERE course_id = $1
          AND (
              source_url = $2
              OR title = $3
          )
        ORDER BY
            CASE WHEN source_url = $2 AND title = $3 THEN 0
                 WHEN source_url = $2 THEN 1
                 WHEN title = $3 THEN 2
                 ELSE 3
            END,
            COALESCE(question_count, 0) DESC,
            updated_at DESC NULLS LAST,
            created_at DESC NULLS LAST
    `, [courseId, exam.exam_url, examTitle]);

    const rows = result.rows || [];
    if (rows.length <= 1) return rows[0] || null;

    const keeper = rows[0];
    for (const row of rows.slice(1)) {
        await mergeExamRows(keeper.id, row.id);
    }

    return keeper;
}

async function upsertExam(courseId, exam) {
    const examTitle = fitVarchar(exam.title, 255, 'Sinav');
    const examYearLabel = fitVarchar(exam.exam_year_label, 50, 'Yil');
    const year = normalizeAcademicYear(examTitle) || normalizeAcademicYear(exam.exam_name);
    const existing = await getExistingExam(courseId, exam);
    if (existing) {
        const result = await query(`
            UPDATE exams
            SET title = $2,
                exam_year_label = $3,
                exam_year_start = $4,
                exam_year_end = $5,
                exam_type = $6,
                source_url = $7,
                source_hash = $8,
                is_active = true,
                updated_at = NOW()
            WHERE id = $1
            RETURNING id
        `, [
            existing.id,
            examTitle,
            examYearLabel,
            year?.exam_year_start || null,
            year?.exam_year_end || null,
            exam.exam_type,
            exam.exam_url,
            hashText(`${exam.exam_url}|${examTitle}`)
        ]);
        return result.rows[0].id;
    }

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
        examTitle,
        examYearLabel,
        year?.exam_year_start || null,
        year?.exam_year_end || null,
        exam.exam_type,
        exam.exam_url,
        hashText(`${exam.exam_url}|${examTitle}`)
    ]);

    return result.rows[0].id;
}

async function upsertQuestion(examId, question) {
    if (question.question_no !== null && question.question_no !== undefined) {
        await query(`
            DELETE FROM questions
            WHERE exam_id = $1
              AND question_no = $2
              AND source_hash IS DISTINCT FROM $3
        `, [examId, question.question_no, question.source_hash || null]);
    }

    if (question.source_hash) {
        await query(`
            DELETE FROM questions
            WHERE exam_id = $1
              AND source_hash = $2
              AND question_no IS DISTINCT FROM $3
        `, [examId, question.source_hash, question.question_no ?? null]);
    }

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
        ].filter((value) => value !== undefined && value !== null && String(value).trim() !== '')),
        question.option_a,
        question.option_b,
        question.option_c,
        question.option_d,
        question.option_e,
        question.correct_option,
        question.source_hash
    ]);
}

async function deleteExamTreeIfEmpty(examId) {
    await query(`
        DELETE FROM exams
        WHERE id = $1
          AND NOT EXISTS (
              SELECT 1
              FROM questions
              WHERE exam_id = $1
          )
    `, [examId]);
}

async function cleanupEmptyHierarchy() {
    await query(`
        DELETE FROM exams e
        WHERE NOT EXISTS (
            SELECT 1
            FROM questions q
            WHERE q.exam_id = e.id
        )
    `);

    await query(`
        DELETE FROM courses c
        WHERE NOT EXISTS (
            SELECT 1
            FROM exams e
            WHERE e.course_id = c.id
        )
    `);

    await query(`
        DELETE FROM departments d
        WHERE NOT EXISTS (
            SELECT 1
            FROM courses c
            WHERE c.department_id = d.id
        )
    `);

    await query(`
        DELETE FROM universities u
        WHERE NOT EXISTS (
            SELECT 1
            FROM departments d
            WHERE d.university_id = u.id
        )
    `);
}

async function cleanupDuplicateExams() {
    await query(`
        WITH ranked AS (
            SELECT
                id,
                ROW_NUMBER() OVER (
                    PARTITION BY course_id, source_url
                    ORDER BY
                        COALESCE(question_count, 0) DESC,
                        updated_at DESC NULLS LAST,
                        created_at DESC NULLS LAST,
                        id DESC
                ) AS rn
            FROM exams
            WHERE source_url IS NOT NULL
        ),
        losers AS (
            SELECT id
            FROM ranked
            WHERE rn > 1
        )
        DELETE FROM questions q
        USING losers
        WHERE q.exam_id = losers.id
    `);

    await query(`
        WITH ranked AS (
            SELECT
                id,
                ROW_NUMBER() OVER (
                    PARTITION BY course_id, source_url
                    ORDER BY
                        COALESCE(question_count, 0) DESC,
                        updated_at DESC NULLS LAST,
                        created_at DESC NULLS LAST,
                        id DESC
                ) AS rn
            FROM exams
            WHERE source_url IS NOT NULL
        )
        DELETE FROM exams e
        USING ranked r
        WHERE e.id = r.id
          AND r.rn > 1
    `);
}

async function refreshSummaryCounts(summary) {
    const counts = await query(`
        SELECT
            (SELECT COUNT(*)::int FROM universities) AS universities,
            (SELECT COUNT(*)::int FROM departments) AS departments,
            (SELECT COUNT(*)::int FROM courses) AS courses,
            (SELECT COUNT(*)::int FROM exams) AS exams,
            (SELECT COUNT(*)::int FROM questions) AS questions
    `);

    Object.assign(summary, counts.rows[0] || {});
}

function buildOptions() {
    return {
        mode: process.env.SCRAPER_MODE || 'incremental',
        universityKey: process.env.SCRAPER_UNIVERSITY_KEY || 'ALL',
        seedLimit: Number(process.env.SEED_LIMIT || 0),
        courseLimit: Number(process.env.COURSE_LIMIT || 0),
        examLimit: Number(process.env.EXAM_LIMIT || 0),
        forceExams: String(process.env.SCRAPER_FORCE_EXAMS || '').toLowerCase() === 'true'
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
        zero_exam_courses: 0,
        zero_question_exams: 0,
        answer_only_exams: 0,
        issues: 0,
        mode: options.mode,
        university_key: options.universityKey
    };

    await migrateV2();
    await rebuildSeedsIfNeeded();

    const runId = await createRun(options.mode, 'lolonolo');
    let shuttingDown = false;

    const shutdown = () => {
        shuttingDown = true;
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);

    try {
        let seeds = loadCanonicalSeeds();
        if (options.universityKey !== 'ALL') {
            seeds = seeds.filter((seed) => seed.university_key === options.universityKey);
        }
        if (options.seedLimit > 0) seeds = seeds.slice(0, options.seedLimit);

        for (const seed of seeds) {
            if (shuttingDown) throw createCancelledError();
            assertNotCancelled();
            console.log(`[scraper] university -> ${seed.university_name}`);
            const universityId = await upsertUniversity(seed);
            summary.universities += 1;

            let departmentResult;
            try {
                departmentResult = await crawlDepartment(seed, { retries: 4, retryDelayMs: 1500, minDelayMs: 1200 });
            } catch (err) {
                summary.issues += 1;
                await writeIssue(runId, 'department', seed.department_url, err.code || 'DEPARTMENT_CRAWL_ERROR', err.message, {
                    university_key: seed.university_key,
                    department_name: seed.department_name
                });
                console.error(`[scraper] department failed -> ${seed.department_name}: ${err.message}`);
                await updateRun(runId, 'running', summary);
                continue;
            }

            const departmentId = await upsertDepartment(universityId, departmentResult.department);
            summary.departments += 1;
            console.log(`[scraper] department -> ${departmentResult.department.department_name}: ${departmentResult.courses.length} course(s)`);

            if (departmentResult.courses.length === 0) {
                summary.issues += 1;
                await writeIssue(runId, 'department', seed.department_url, 'DEPARTMENT_WITHOUT_COURSES', 'Department page returned zero courses.', {
                    university_key: seed.university_key,
                    department_name: departmentResult.department.department_name
                });
            }

            const courses = options.courseLimit > 0 ? departmentResult.courses.slice(0, options.courseLimit) : departmentResult.courses;
            for (let index = 0; index < courses.length; index += 1) {
                if (shuttingDown) throw createCancelledError();
                assertNotCancelled();
                const course = courses[index];
                const courseId = await upsertCourse(departmentId, course, index + 1);
                summary.courses += 1;

                let courseResult;
                try {
                    courseResult = await crawlCourse(course, { retries: 4, retryDelayMs: 1500, minDelayMs: 1200 });
                } catch (err) {
                    summary.issues += 1;
                    await writeIssue(runId, 'course', course.course_url, err.code || 'COURSE_CRAWL_ERROR', err.message, {
                        course_name: course.course_name,
                        department_id: departmentId
                    });
                    console.error(`[scraper] course failed -> ${course.course_name}: ${err.message}`);
                    await updateRun(runId, 'running', summary);
                    continue;
                }

                const exams = options.examLimit > 0 ? courseResult.exams.slice(0, options.examLimit) : courseResult.exams;
                console.log(`[scraper] course -> ${course.course_name}: ${exams.length} exam(s)`);

                if (exams.length === 0) {
                    summary.zero_exam_courses += 1;
                    summary.issues += 1;
                    await writeIssue(runId, 'course', course.course_url, 'COURSE_WITHOUT_EXAMS', 'Course page returned zero exams.', {
                        course_name: course.course_name,
                        department_id: departmentId,
                        diagnostics: courseResult.diagnostics || null
                    });
                    await updateRun(runId, 'running', summary);
                }

                for (let examIndex = 0; examIndex < exams.length; examIndex += 1) {
                    if (shuttingDown) throw createCancelledError();
                    assertNotCancelled();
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
                        examResult = await crawlExam(exam, { retries: 4, retryDelayMs: 1500, minDelayMs: 1200 });
                    } catch (err) {
                        summary.issues += 1;
                        await writeIssue(runId, 'exam', exam.exam_url, err.code || 'EXAM_CRAWL_ERROR', err.message, {
                            course_name: course.course_name,
                            exam_title: exam.title
                        });
                        console.error(`[scraper] exam failed -> ${exam.title}: ${err.message}`);
                        await updateRun(runId, 'running', summary);
                        continue;
                    }

                    for (const question of examResult.questions) {
                        await upsertQuestion(examId, question);
                        summary.questions += 1;
                    }

                    if (examResult.questions.length === 0) {
                        summary.zero_question_exams += 1;
                        if (examResult.parser === 'answer_only') {
                            summary.answer_only_exams += 1;
                        } else {
                            summary.issues += 1;
                            await writeIssue(runId, 'exam', exam.exam_url, 'EXAM_WITHOUT_QUESTIONS', 'Exam page returned zero parsed questions.', {
                                course_name: course.course_name,
                                exam_title: exam.title,
                                parser: examResult.parser || 'unknown',
                                final_url: examResult.finalUrl || exam.exam_url
                            });
                        }
                        await deleteExamTreeIfEmpty(examId);
                        console.warn(`[scraper] exam removed -> ${exam.title}: ${examResult.parser === 'answer_only' ? 'answer-only page skipped' : 'zero parsed questions'}`);
                        await updateRun(runId, 'running', summary);
                        continue;
                    }

                    if (examResult.questions.length < MIN_VALID_EXAM_QUESTIONS) {
                        summary.zero_question_exams += 1;
                        summary.issues += 1;
                        await writeIssue(runId, 'exam', exam.exam_url, 'EXAM_WITH_TOO_FEW_QUESTIONS', `Exam page returned only ${examResult.questions.length} parsed questions.`, {
                            course_name: course.course_name,
                            exam_title: exam.title,
                            parser: examResult.parser || 'unknown',
                            final_url: examResult.finalUrl || exam.exam_url,
                            question_count: examResult.questions.length
                        });
                        await deleteExamTreeIfEmpty(examId);
                        console.warn(`[scraper] exam removed -> ${exam.title}: only ${examResult.questions.length} parsed question(s)`);
                        await updateRun(runId, 'running', summary);
                        continue;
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

        await cleanupDuplicateExams();
        await cleanupEmptyHierarchy();
        await refreshSummaryCounts(summary);
        await updateRun(runId, 'success', summary);
        console.log(JSON.stringify(summary, null, 2));
        return { runId, summary };
    } catch (err) {
        if (err.code === 'SCRAPER_CANCELLED') {
            await updateRun(runId, 'cancelled', summary, err.message);
            return { runId, summary, cancelled: true };
        }
        summary.issues += 1;
        await writeIssue(runId, 'scraper', null, err.code || 'SCRAPER_ERROR', err.message, { stack: err.stack });
        await updateRun(runId, 'error', summary, err.message);
        throw err;
    } finally {
        clearStopRequest();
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
