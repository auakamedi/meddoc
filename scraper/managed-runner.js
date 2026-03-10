const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { migrateV2, query } = require('../db-v2');
const {
  UNIVERSITY_CONFIG,
  cleanDepartmentName,
  extractDepartmentCourses,
  findExamLinks,
  parseExamQuestions,
} = require('./lolonolo');

const REQUEST_DELAY_MS = Number(process.env.SCRAPER_DELAY_MS || 350);
const FILTER_UNIVERSITY = process.env.SCRAPER_UNIVERSITY || null;
const FILTER_DEPARTMENT = process.env.SCRAPER_DEPARTMENT || null;
const FORCE_FULL = String(process.env.SCRAPER_FORCE_FULL || '').trim() === '1';

function loadDepartmentSeeds() {
  const preferred = path.join(__dirname, 'department-seeds.generated.json');
  const fallback = path.join(__dirname, 'department-seeds.json');
  const sourcePath = fs.existsSync(preferred) ? preferred : fallback;
  return JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hashString(value = '') {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function normalizeText(value = '') {
  return String(value).replace(/\s+/g, ' ').trim();
}

function normalizeForMatch(value = '') {
  return normalizeText(value)
    .toLocaleLowerCase('tr-TR')
    .replace(/\u0131/g, 'i')
    .replace(/\u011f/g, 'g')
    .replace(/\u00fc/g, 'u')
    .replace(/\u015f/g, 's')
    .replace(/\u00f6/g, 'o')
    .replace(/\u00e7/g, 'c')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function buildSourceKey(type, ...parts) {
  return `${type}:${hashString(parts.filter(Boolean).join('::')).slice(0, 32)}`;
}

async function emitProgress(callback, payload) {
  if (typeof callback === 'function') {
    await callback(payload);
  }
}

function createStopError() {
  const error = new Error('STOP_REQUESTED');
  error.code = 'STOP_REQUESTED';
  return error;
}

async function assertNotStopped(shouldStop) {
  if (typeof shouldStop === 'function' && shouldStop()) {
    throw createStopError();
  }
}

function logMessage(logger, message) {
  if (typeof logger === 'function') logger(message);
}

async function ensureManagedScraperColumns() {
  await query(`
    ALTER TABLE scraper_sources ADD COLUMN IF NOT EXISTS source_type VARCHAR(30);
    ALTER TABLE scraper_sources ADD COLUMN IF NOT EXISTS source_key VARCHAR(255);
    ALTER TABLE scraper_sources ADD COLUMN IF NOT EXISTS parent_url VARCHAR(500);
    ALTER TABLE scraper_sources ADD COLUMN IF NOT EXISTS last_content_hash VARCHAR(64);
    ALTER TABLE scraper_sources ADD COLUMN IF NOT EXISTS last_status VARCHAR(20);
    ALTER TABLE scraper_sources ADD COLUMN IF NOT EXISTS last_error TEXT;
    ALTER TABLE scraper_sources ADD COLUMN IF NOT EXISTS meta JSONB DEFAULT '{}'::jsonb;
    ALTER TABLE scraper_sources ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
    ALTER TABLE scraper_sources ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
  `);

  await query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_scraper_sources_source_key_unique ON scraper_sources(source_key);
    CREATE INDEX IF NOT EXISTS idx_scraper_sources_type_status ON scraper_sources(source_type, last_status);
  `);
}

async function upsertScraperSource({ name, url, universityId, sourceType, sourceKey, parentUrl = null, meta = {} }) {
  const existing = await query('SELECT * FROM scraper_sources WHERE source_key = $1 LIMIT 1', [sourceKey]);
  const metaJson = JSON.stringify(meta || {});

  if (existing.rows.length) {
    await query(
      `UPDATE scraper_sources
       SET name = $2, url = $3, university_id = $4, source_type = $5, parent_url = $6,
           meta = COALESCE(meta, '{}'::jsonb) || $7::jsonb, updated_at = NOW(), is_active = true
       WHERE id = $1`,
      [existing.rows[0].id, name, url, universityId || null, sourceType, parentUrl, metaJson]
    );
    return existing.rows[0];
  }

  const inserted = await query(
    `INSERT INTO scraper_sources (name, url, university_id, source_type, source_key, parent_url, meta, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, true)
     RETURNING *`,
    [name, url, universityId || null, sourceType, sourceKey, parentUrl, metaJson]
  );
  return inserted.rows[0];
}

async function markSourceSuccess(sourceId, contentHash, meta = {}) {
  await query(
    `UPDATE scraper_sources
     SET last_scraped_at = NOW(), last_content_hash = $2, last_status = 'success', last_error = NULL,
         meta = COALESCE(meta, '{}'::jsonb) || $3::jsonb, updated_at = NOW(), is_active = true
     WHERE id = $1`,
    [sourceId, contentHash, JSON.stringify(meta || {})]
  );
}

async function markSourceError(sourceId, errorMessage, meta = {}) {
  await query(
    `UPDATE scraper_sources
     SET last_status = 'error', last_error = $2,
         meta = COALESCE(meta, '{}'::jsonb) || $3::jsonb, updated_at = NOW()
     WHERE id = $1`,
    [sourceId, String(errorMessage || 'Unknown error'), JSON.stringify(meta || {})]
  );
}

async function fetchTrackedPage({ fetchHtml, name, url, universityId, sourceType, sourceKey, parentUrl = null, meta = {}, forceFull = false }) {
  const html = await fetchHtml(url);
  const contentHash = hashString(html);
  const source = await upsertScraperSource({ name, url, universityId, sourceType, sourceKey, parentUrl, meta });
  const unchanged = !forceFull && source.last_status === 'success' && source.last_content_hash === contentHash;
  return { source, html, contentHash, unchanged };
}
function dedupeExamPayloads(exams = []) {
  const byIdentity = new Map();

  for (const exam of exams) {
    if (exam?.skipped && exam?.existingExamId) {
      byIdentity.set(`existing:${exam.existingExamId}`, exam);
      continue;
    }

    const metadata = exam?.metadata || {};
    const identityKey = [
      metadata.yearLabel || '',
      metadata.term || '',
      metadata.type || '',
      exam?.sourceUrl || ''
    ].join('::');

    if (!byIdentity.has(identityKey)) {
      byIdentity.set(identityKey, exam);
      continue;
    }

    const current = byIdentity.get(identityKey);
    const currentCount = Array.isArray(current?.questions) ? current.questions.length : 0;
    const nextCount = Array.isArray(exam?.questions) ? exam.questions.length : 0;
    if (nextCount > currentCount) {
      byIdentity.set(identityKey, exam);
    }
  }

  return [...byIdentity.values()];
}
async function upsertUniversity(config) {
  const existing = await query('SELECT id FROM universities WHERE name = $1 LIMIT 1', [config.name]);
  if (existing.rows.length) {
    await query('UPDATE universities SET source_url = $2, slug = $3, is_active = true WHERE id = $1', [existing.rows[0].id, config.sourceUrl, config.slug]);
    return existing.rows[0].id;
  }

  const inserted = await query(
    'INSERT INTO universities (name, source_url, slug, is_active) VALUES ($1, $2, $3, true) RETURNING id',
    [config.name, config.sourceUrl, config.slug]
  );
  return inserted.rows[0].id;
}

async function upsertDepartment(universityId, department) {
  const existing = await query('SELECT id FROM departments WHERE university_id = $1 AND name = $2 LIMIT 1', [universityId, department.name]);
  if (existing.rows.length) {
    await query('UPDATE departments SET source_url = $2, slug = $3 WHERE id = $1', [existing.rows[0].id, department.sourceUrl, department.slug]);
    return existing.rows[0].id;
  }

  const inserted = await query(
    'INSERT INTO departments (university_id, name, source_url, slug) VALUES ($1, $2, $3, $4) RETURNING id',
    [universityId, department.name, department.sourceUrl, department.slug]
  );
  return inserted.rows[0].id;
}

async function upsertCourse(departmentId, course) {
  const existing = await query(
    `SELECT id FROM courses
     WHERE department_id = $1 AND name = $2
       AND COALESCE(year_number, 0) = COALESCE($3, 0)
       AND COALESCE(semester, '') = COALESCE($4, '')
     LIMIT 1`,
    [departmentId, course.name, course.yearNumber, course.semester]
  );

  if (existing.rows.length) {
    await query(
      `UPDATE courses
       SET source_url = $2, slug = $3, year_number = $4, semester = $5, year_label = $6
       WHERE id = $1`,
      [existing.rows[0].id, course.sourceUrl, course.slug, course.yearNumber, course.semester, course.yearLabel]
    );
    return existing.rows[0].id;
  }

  const inserted = await query(
    `INSERT INTO courses (department_id, name, source_url, slug, year_number, semester, year_label)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [departmentId, course.name, course.sourceUrl, course.slug, course.yearNumber, course.semester, course.yearLabel]
  );
  return inserted.rows[0].id;
}

async function upsertExam(courseId, exam, sourceUrl) {
  const existing = await query('SELECT id FROM exams WHERE source_key = $1 LIMIT 1', [exam.sourceKey]);
  if (existing.rows.length) {
    await query(
      `UPDATE exams
       SET course_id = $2, year = $3, term = $4, type = $5, source_url = $6, title = $7
       WHERE id = $1`,
      [existing.rows[0].id, courseId, exam.yearLabel, exam.term, exam.type, sourceUrl, exam.title]
    );
    return existing.rows[0].id;
  }

  const fallback = await query(
    `SELECT id FROM exams
     WHERE course_id = $1 AND COALESCE(year, '') = COALESCE($2, '')
       AND COALESCE(term, '') = COALESCE($3, '') AND COALESCE(type, '') = COALESCE($4, '')
     LIMIT 1`,
    [courseId, exam.yearLabel, exam.term, exam.type]
  );

  if (fallback.rows.length) {
    await query(
      'UPDATE exams SET source_url = $2, source_key = $3, title = $4 WHERE id = $1',
      [fallback.rows[0].id, sourceUrl, exam.sourceKey, exam.title]
    );
    return fallback.rows[0].id;
  }

  try {
    const inserted = await query(
      `INSERT INTO exams (course_id, year, term, type, source_url, source_key, title, question_count)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 0)
       RETURNING id`,
      [courseId, exam.yearLabel, exam.term, exam.type, sourceUrl, exam.sourceKey, exam.title]
    );
    return inserted.rows[0].id;
  } catch (error) {
    if (error?.code !== '23505') {
      throw error;
    }

    const collision = await query(
      `SELECT id FROM exams
       WHERE course_id = $1 AND COALESCE(year, '') = COALESCE($2, '')
         AND COALESCE(term, '') = COALESCE($3, '') AND COALESCE(type, '') = COALESCE($4, '')
       LIMIT 1`,
      [courseId, exam.yearLabel, exam.term, exam.type]
    );

    if (!collision.rows.length) {
      throw error;
    }

    await query(
      'UPDATE exams SET source_url = $2, source_key = $3, title = $4 WHERE id = $1',
      [collision.rows[0].id, sourceUrl, exam.sourceKey, exam.title]
    );
    return collision.rows[0].id;
  }
}

async function refreshExamQuestionCount(examId) {
  await query(`UPDATE exams SET question_count = (SELECT COUNT(*)::int FROM questions WHERE exam_id = $1) WHERE id = $1`, [examId]);
}

async function syncExamQuestions(examId, examSourceKey, examSourceUrl, questions) {
  let inserted = 0;
  let updated = 0;
  const seenHashes = [];

  for (const question of questions) {
    const sourceHash = hashString([
      examSourceKey,
      question.questionNo,
      normalizeForMatch(question.questionText),
      JSON.stringify(question.options),
    ].join('::'));
    seenHashes.push(sourceHash);

    const existing = await query('SELECT id FROM questions WHERE source_hash = $1 LIMIT 1', [sourceHash]);
    if (existing.rows.length) {
      await query(
        `UPDATE questions
         SET exam_id = $2, question_text = $3, options = $4, explanation = $5, source_url = $6, source_question_no = $7
         WHERE id = $1`,
        [existing.rows[0].id, examId, question.questionText, JSON.stringify(question.options), question.explanation, examSourceUrl, question.questionNo]
      );
      updated += 1;
      continue;
    }

    await query(
      `INSERT INTO questions (exam_id, question_text, options, explanation, source_url, source_question_no, source_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [examId, question.questionText, JSON.stringify(question.options), question.explanation, examSourceUrl, question.questionNo, sourceHash]
    );
    inserted += 1;
  }

  if (seenHashes.length > 0) {
    const placeholders = seenHashes.map((_, index) => `$${index + 2}`).join(', ');
    await query(`DELETE FROM questions WHERE exam_id = $1 AND source_hash NOT IN (${placeholders})`, [examId, ...seenHashes]);
  }

  await refreshExamQuestionCount(examId);
  return { inserted, updated };
}

async function syncDepartmentCourses(departmentId, keptCourseIds) {
  if (!keptCourseIds.length) return;
  const placeholders = keptCourseIds.map((_, index) => `$${index + 2}`).join(', ');
  await query(`DELETE FROM courses WHERE department_id = $1 AND id NOT IN (${placeholders})`, [departmentId, ...keptCourseIds]);
}

async function syncCourseExams(courseId, keptExamIds) {
  if (!keptExamIds.length) return;
  const placeholders = keptExamIds.map((_, index) => `$${index + 2}`).join(', ');
  await query(`DELETE FROM exams WHERE course_id = $1 AND id NOT IN (${placeholders})`, [courseId, ...keptExamIds]);
}

async function findExamIdBySourceUrl(sourceUrl) {
  const existing = await query('SELECT id FROM exams WHERE source_url = $1 LIMIT 1', [sourceUrl]);
  return existing.rows[0]?.id || null;
}
async function fetchHtml(url) {
  const axios = require('axios');
  let lastError = null;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await axios.get(url, {
        timeout: 20000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8',
        },
      });
      return response.data;
    } catch (error) {
      lastError = error;
      await sleep(700 * (attempt + 1));
    }
  }

  throw lastError;
}

async function scrapeCourse(course, universityId, summary, options) {
  const { forceFull, shouldStop, onProgress, universityKey, departmentName, departmentUrl } = options;
  const courseSourceKey = buildSourceKey('course', course.sourceUrl, course.name, course.yearNumber || 0, course.semester || '');
  const trackedCourse = await fetchTrackedPage({
    fetchHtml,
    name: course.name,
    url: course.sourceUrl,
    universityId,
    sourceType: 'course',
    sourceKey: courseSourceKey,
    parentUrl: departmentUrl,
    meta: {
      university_key: universityKey,
      department_name: departmentName,
      course_name: course.name,
      year_label: course.yearLabel,
      semester: course.semester,
    },
    forceFull,
  });

  if (trackedCourse.unchanged) {
    summary.skippedCourses += 1;
    await markSourceSuccess(trackedCourse.source.id, trackedCourse.contentHash, { skipped: true, course_name: course.name });
    await emitProgress(onProgress, {
      stage: 'course_skipped',
      university_key: universityKey,
      current_department: departmentName,
      current_course: course.name,
      questions_saved: summary.questionsInserted,
      questions_updated: summary.questionsUpdated,
      skipped_courses: summary.skippedCourses,
      skipped_exams: summary.skippedExams,
      errors_count: summary.errors.length,
    });
    return { exams: [] };
  }

  const primaryExam = parseExamQuestions(trackedCourse.html, course.sourceUrl, course);
  const links = findExamLinks(trackedCourse.html, course.sourceUrl);
  const exams = [];

  if (primaryExam.questions.length > 0) {
    exams.push({ sourceUrl: course.sourceUrl, metadata: primaryExam.metadata, questions: primaryExam.questions });
  }

  for (const link of links) {
    await assertNotStopped(shouldStop);
    await sleep(REQUEST_DELAY_MS);

    try {
      const trackedExam = await fetchTrackedPage({
        fetchHtml,
        name: link.title,
        url: link.url,
        universityId,
        sourceType: 'exam',
        sourceKey: buildSourceKey('exam', link.url),
        parentUrl: course.sourceUrl,
        meta: {
          university_key: universityKey,
          department_name: departmentName,
          course_name: course.name,
        },
        forceFull,
      });

      if (trackedExam.unchanged) {
        summary.skippedExams += 1;
        await markSourceSuccess(trackedExam.source.id, trackedExam.contentHash, { skipped: true, course_name: course.name });
        const existingExamId = await findExamIdBySourceUrl(link.url);
        if (existingExamId) exams.push({ skipped: true, existingExamId });
        continue;
      }

      const examResult = parseExamQuestions(trackedExam.html, link.url, course);
      if (examResult.questions.length === 0) {
        await markSourceSuccess(trackedExam.source.id, trackedExam.contentHash, { skipped: false, empty: true, course_name: course.name });
        continue;
      }

      exams.push({
        sourceUrl: link.url,
        metadata: examResult.metadata,
        questions: examResult.questions,
        trackedSourceId: trackedExam.source.id,
        trackedContentHash: trackedExam.contentHash,
      });
    } catch (error) {
      summary.errors.push(`Course ${course.name}: ${error.message}`);
    }
  }

  await markSourceSuccess(trackedCourse.source.id, trackedCourse.contentHash, {
    skipped: false,
    course_name: course.name,
    exam_links_found: links.length,
    year_label: course.yearLabel,
  });

  return { exams };
}

async function runManagedScraper(options = {}) {
  const forceFull = options.forceFull ?? FORCE_FULL;
  const logger = options.logger || console.log;
  const onProgress = options.onProgress || null;
  const shouldStop = options.shouldStop || (() => false);

  await migrateV2();
  await ensureManagedScraperColumns();
  const seeds = loadDepartmentSeeds();

  const selectedUniversities = FILTER_UNIVERSITY
    ? Object.values(UNIVERSITY_CONFIG).filter((item) => item.key === FILTER_UNIVERSITY)
    : Object.values(UNIVERSITY_CONFIG);

  const summary = {
    universities: 0,
    departments: 0,
    courses: 0,
    exams: 0,
    questionsInserted: 0,
    questionsUpdated: 0,
    skippedDepartments: 0,
    skippedCourses: 0,
    skippedExams: 0,
    forceFull,
    errors: [],
  };

  for (const universityConfig of selectedUniversities) {
    await assertNotStopped(shouldStop);
    const universityId = await upsertUniversity(universityConfig);
    summary.universities += 1;
    const seededDepartments = (seeds[universityConfig.key]?.departments || []).filter((department) => {
      if (!FILTER_DEPARTMENT) return true;
      return normalizeForMatch(department.name).includes(normalizeForMatch(FILTER_DEPARTMENT));
    });

    logMessage(logger, `[scraper] ${universityConfig.key}: ${seededDepartments.length} department seed(s)`);
    await emitProgress(onProgress, {
      stage: 'university_started', university_key: universityConfig.key, departments_total: seededDepartments.length,
      departments_done: 0, questions_saved: summary.questionsInserted, questions_updated: summary.questionsUpdated,
      skipped_departments: summary.skippedDepartments, skipped_courses: summary.skippedCourses,
      skipped_exams: summary.skippedExams, errors_count: summary.errors.length, force_full: forceFull,
    });

    for (let departmentIndex = 0; departmentIndex < seededDepartments.length; departmentIndex += 1) {
      await assertNotStopped(shouldStop);
      const seededDepartment = seededDepartments[departmentIndex];
      const department = {
        name: cleanDepartmentName(seededDepartment.name, seededDepartment.url),
        sourceUrl: seededDepartment.url,
        slug: buildSourceKey('department-name', seededDepartment.url).replace(':', '-'),
      };
      const departmentId = await upsertDepartment(universityId, department);
      summary.departments += 1;
      logMessage(logger, `[scraper] department -> ${department.name}`);

      try {
        await sleep(REQUEST_DELAY_MS);
        const trackedDepartment = await fetchTrackedPage({
          fetchHtml,
          name: department.name,
          url: department.sourceUrl,
          universityId,
          sourceType: 'department',
          sourceKey: buildSourceKey('department', universityConfig.key, department.sourceUrl),
          meta: { university_key: universityConfig.key, department_name: department.name },
          forceFull,
        });

        if (trackedDepartment.unchanged) {
          summary.skippedDepartments += 1;
          await markSourceSuccess(trackedDepartment.source.id, trackedDepartment.contentHash, { skipped: true, department_name: department.name });
          await emitProgress(onProgress, {
            stage: 'department_skipped', university_key: universityConfig.key, current_department: department.name,
            departments_total: seededDepartments.length, departments_done: departmentIndex + 1,
            questions_saved: summary.questionsInserted, questions_updated: summary.questionsUpdated,
            skipped_departments: summary.skippedDepartments, skipped_courses: summary.skippedCourses,
            skipped_exams: summary.skippedExams, errors_count: summary.errors.length, force_full: forceFull,
          });
          continue;
        }

        const courses = extractDepartmentCourses(trackedDepartment.html, department.sourceUrl);
        logMessage(logger, `[scraper] ${department.name}: ${courses.length} course(s)`);
        const keptCourseIds = [];
        for (let courseIndex = 0; courseIndex < courses.length; courseIndex += 1) {
          await assertNotStopped(shouldStop);
          const course = courses[courseIndex];
          const courseId = await upsertCourse(departmentId, course);
          keptCourseIds.push(courseId);
          summary.courses += 1;

          try {
            await sleep(REQUEST_DELAY_MS);
            const result = await scrapeCourse(course, universityId, summary, {
              forceFull,
              shouldStop,
              onProgress,
              universityKey: universityConfig.key,
              departmentName: department.name,
              departmentUrl: department.sourceUrl,
            });

            const keptExamIds = [];
            const activeExams = result.exams.filter((item) => !item.skipped && item.metadata && Array.isArray(item.questions));
            if (activeExams.length > 0) {
              logMessage(logger, `[scraper] course -> ${course.name}: ${activeExams.length} exam(s)`);
            }

            for (const exam of result.exams) {
              if (exam.skipped && exam.existingExamId) {
                keptExamIds.push(exam.existingExamId);
                continue;
              }

              const examId = await upsertExam(courseId, exam.metadata, exam.sourceUrl);
              keptExamIds.push(examId);
              summary.exams += 1;

              const syncResult = await syncExamQuestions(examId, exam.metadata.sourceKey, exam.sourceUrl, exam.questions);
              summary.questionsInserted += syncResult.inserted;
              summary.questionsUpdated += syncResult.updated;

              if (exam.trackedSourceId) {
                await markSourceSuccess(exam.trackedSourceId, exam.trackedContentHash, {
                  skipped: false,
                  university_key: universityConfig.key,
                  department_name: department.name,
                  course_name: course.name,
                  exam_title: exam.metadata.title,
                  question_count: exam.questions.length,
                  exam_type: exam.metadata.type,
                  exam_year: exam.metadata.yearLabel,
                });
              }
            }

            if (keptExamIds.length > 0) {
              await syncCourseExams(courseId, keptExamIds);
            }

            await emitProgress(onProgress, {
              stage: 'course_processed', university_key: universityConfig.key, current_department: department.name,
              current_course: course.name, last_completed_course: course.name,
              departments_total: seededDepartments.length, departments_done: departmentIndex,
              courses_total: courses.length, courses_done: courseIndex + 1,
              questions_saved: summary.questionsInserted, questions_updated: summary.questionsUpdated,
              skipped_departments: summary.skippedDepartments, skipped_courses: summary.skippedCourses,
              skipped_exams: summary.skippedExams, errors_count: summary.errors.length,
              last_course_questions: activeExams.reduce((total, exam) => total + exam.questions.length, 0),
              force_full: forceFull,
            });
          } catch (error) {
            summary.errors.push(`Course ${course.name}: ${error.message}`);
          }
        }

        if (keptCourseIds.length > 0) {
          await syncDepartmentCourses(departmentId, keptCourseIds);
        }

        await markSourceSuccess(trackedDepartment.source.id, trackedDepartment.contentHash, {
          skipped: false,
          university_key: universityConfig.key,
          department_name: department.name,
          courses_found: courses.length,
        });

        await emitProgress(onProgress, {
          stage: 'department_processed', university_key: universityConfig.key, current_department: department.name,
          departments_total: seededDepartments.length, departments_done: departmentIndex + 1,
          questions_saved: summary.questionsInserted, questions_updated: summary.questionsUpdated,
          skipped_departments: summary.skippedDepartments, skipped_courses: summary.skippedCourses,
          skipped_exams: summary.skippedExams, errors_count: summary.errors.length, force_full: forceFull,
        });
      } catch (error) {
        summary.errors.push(`Department ${department.name}: ${error.message}`);
        const source = await upsertScraperSource({
          name: department.name,
          url: department.sourceUrl,
          universityId,
          sourceType: 'department',
          sourceKey: buildSourceKey('department', universityConfig.key, department.sourceUrl),
          meta: { university_key: universityConfig.key, department_name: department.name },
        });
        await markSourceError(source.id, error.message, { university_key: universityConfig.key, department_name: department.name });
      }
    }
  }

  return summary;
}

module.exports = {
  runManagedScraper,
};



