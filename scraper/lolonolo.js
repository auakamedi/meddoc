const axios = require('axios');
const cheerio = require('cheerio');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { migrateV2, query } = require('../db-v2');

const DOMAIN = 'https://lolonolo.com';
const REQUEST_TIMEOUT_MS = 20000;
const REQUEST_DELAY_MS = Number(process.env.SCRAPER_DELAY_MS || 350);
const EXAM_LINK_LIMIT = Number(process.env.SCRAPER_EXAM_LINK_LIMIT || 24);
const FILTER_UNIVERSITY = process.env.SCRAPER_UNIVERSITY || null;
const FILTER_DEPARTMENT = process.env.SCRAPER_DEPARTMENT || null;

const UNIVERSITY_CONFIG = {
  AUZEF: {
    key: 'AUZEF',
    slug: 'auzef',
    name: 'Istanbul Universitesi AUZEF',
    sourceUrl: `${DOMAIN}/auzef/`,
  },
  ANADOLU_AOF: {
    key: 'ANADOLU_AOF',
    slug: 'anadolu-aof',
    name: 'Anadolu Universitesi AOF',
    sourceUrl: `${DOMAIN}/anadolu-aof/`,
  },
  ATATURK_AOF: {
    key: 'ATATURK_AOF',
    slug: 'ataturk-aof',
    name: 'Ataturk Universitesi AOF',
    sourceUrl: `${DOMAIN}/ataturk-aof/`,
  },
};

const EXAM_TYPE_LABELS = {
  VIZE: 'Vize',
  FINAL: 'Final',
  BUTUNLEME: 'Butunleme',
  TEK_DERS: 'Tek Ders',
  YAZ_OKULU: 'Yaz Okulu',
  CIKMIS_SORULAR: 'Cikmis Sorular',
};
function loadDepartmentSeeds() {
  const preferred = path.join(__dirname, 'department-seeds.generated.json');
  const fallback = path.join(__dirname, 'department-seeds.json');
  const sourcePath = fs.existsSync(preferred) ? preferred : fallback;
  return JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
}


function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function slugify(value = '') {
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

function normalizeText(value = '') {
  return String(value)
    .replace(/&nbsp;/gi, ' ')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

function formatSemesterLabel(yearNumber, semesterKey) {
  if (!yearNumber || !semesterKey) return null;
  return `${yearNumber}. Yil ${semesterKey === 'GUZ' ? 'Guz' : 'Bahar'}`;
}

function detectSemesterKey(value = '') {
  const normalized = normalizeForMatch(value);
  if (normalized.includes('guz')) return 'GUZ';
  if (normalized.includes('bahar')) return 'BAHAR';
  return null;
}

function detectExamTypeKey(value = '') {
  const normalized = normalizeForMatch(value);
  if (!normalized) return null;
  if (normalized.includes('butunleme') || /(^|[^a-z])but([^a-z]|$)/.test(normalized)) return 'BUTUNLEME';
  if (normalized.includes('tek ders') || normalized.includes('uc ders') || normalized.includes('3 ders')) return 'TEK_DERS';
  if (normalized.includes('yaz okulu')) return 'YAZ_OKULU';
  if (normalized.includes('final')) return 'FINAL';
  if (normalized.includes('vize') && !normalized.includes('vizyon')) return 'VIZE';
  if (normalized.includes('cikmis')) return 'CIKMIS_SORULAR';
  return null;
}

function parseAcademicYear(value = '') {
  const match = normalizeText(value).match(/(20\d{2})\s*[-/]\s*(20\d{2})/);
  if (!match) {
    return { label: null, startYear: null, endYear: null };
  }

  const startYear = Number(match[1]);
  const endYear = Number(match[2]);

  return {
    label: `${startYear}-${endYear}`,
    startYear,
    endYear,
  };
}

function cleanDepartmentName(rawName = '', url = '') {
  const text = normalizeText(rawName)
    .replace(/\s*[-–—]\s*$/, '')
    .replace(/^Aof\s+/i, '')
    .replace(/^Ata Aof\s+/i, '')
    .replace(/^Auzef\s+/i, '')
    .trim();

  if (text.length >= 4) return text;

  const lastPart = url.replace(/\/$/, '').split('/').pop() || '';
  return lastPart
    .replace(/^aof-/, '')
    .replace(/^ata-aof-/, '')
    .replace(/^auzef-/, '')
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

async function fetchHtml(url) {
  let lastError = null;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await axios.get(url, {
        timeout: REQUEST_TIMEOUT_MS,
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

function resolveContentRoot($) {
  return $('.entry-content, .post-content, article, main').first();
}

function extractDepartmentCourses(html, departmentUrl) {
  const $ = cheerio.load(html);
  const root = resolveContentRoot($);
  const nodes = root.find('h1,h2,h3,h4,h5,h6,strong,p,li,th,td,a').toArray();
  const courses = [];
  let currentYear = null;
  let currentSemester = null;

  for (const node of nodes) {
    const $node = $(node);
    const tag = node.tagName.toLowerCase();
    const text = normalizeText($node.text());
    const href = tag === 'a' ? $node.attr('href') || '' : '';

    const yearMatch = normalizeForMatch(text).match(/([1-8])\.\s*(?:sinif|yil)/i);
    if (yearMatch) {
      currentYear = Number(yearMatch[1]);
      const explicitSemester = detectSemesterKey(text);
      if (explicitSemester) currentSemester = explicitSemester;
      continue;
    }

    const standaloneSemester = detectSemesterKey(text);
    if (standaloneSemester && !href) {
      currentSemester = standaloneSemester;
      continue;
    }

    if (tag !== 'a' || !href.startsWith(DOMAIN) || href === departmentUrl) continue;

    const courseName = normalizeText(text);
    if (courseName.length < 3) continue;
    if (/indir|abone|uygulama|telegram|shopier|play google|app store|gizlilik|staj|takvim/i.test(`${courseName} ${href}`)) continue;

    courses.push({
      name: courseName,
      sourceUrl: href,
      yearNumber: currentYear,
      semester: currentSemester,
      yearLabel: formatSemesterLabel(currentYear, currentSemester),
      slug: slugify(`${courseName}-${currentYear || 'x'}-${currentSemester || 'x'}`),
    });
  }

  const seen = new Set();
  return courses.filter((course) => {
    const key = `${course.sourceUrl}::${course.yearNumber || ''}::${course.semester || ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function findExamLinks(html, courseUrl) {
  const $ = cheerio.load(html);
  const root = resolveContentRoot($);
  const links = [];

  root.find('a[href]').each((_, element) => {
    const href = $(element).attr('href');
    const text = normalizeText($(element).text());
    if (!href || !href.startsWith(DOMAIN) || href === courseUrl) return;

    const normalized = normalizeForMatch(`${text} ${href}`);
    if (!/(vize|final|butunleme|but|tek ders|yaz okulu|sinav|cikmis)/.test(normalized)) return;

    links.push({
      title: text || href,
      url: href,
    });
  });

  const seen = new Set();
  return links.filter((item) => {
    if (seen.has(item.url)) return false;
    seen.add(item.url);
    return true;
  }).slice(0, EXAM_LINK_LIMIT);
}

function extractOptionsFromText(line) {
  const matches = [...line.matchAll(/(?:^|\s)([A-E])[\)\.]?\s*(.*?)(?=(?:\s+[A-E][\)\.]?\s)|$)/g)];
  return matches
    .map((match) => ({
      key: match[1],
      value: normalizeText(match[2]),
    }))
    .filter((item) => item.value);
}
function inferExamMetadata(html, sourceUrl, fallbackCourse) {
  const $ = cheerio.load(html);
  const titleText = normalizeText($('h1, h2, .entry-title').first().text());
  const bodyText = normalizeText(resolveContentRoot($).text());
  const metadataSource = `${titleText} ${sourceUrl}`;
  const combined = `${titleText} ${bodyText} ${sourceUrl}`;
  const year = parseAcademicYear(metadataSource).label ? parseAcademicYear(metadataSource) : parseAcademicYear(combined);
  const semesterKey = detectSemesterKey(metadataSource) || fallbackCourse.semester || detectSemesterKey(bodyText) || null;
  const typeKey = detectExamTypeKey(metadataSource) || detectExamTypeKey(bodyText) || 'CIKMIS_SORULAR';
  const typeLabel = EXAM_TYPE_LABELS[typeKey];
  const semesterLabel = semesterKey === 'GUZ' ? 'Guz' : semesterKey === 'BAHAR' ? 'Bahar' : null;
  const parts = [];

  if (year.label) parts.push(year.label);
  if (semesterLabel) parts.push(semesterLabel);
  parts.push(typeLabel);
  parts.push('Sinavi');

  return {
    yearLabel: year.label || null,
    startYear: year.startYear,
    endYear: year.endYear,
    term: semesterLabel || null,
    type: typeLabel,
    title: parts.join(' ').trim(),
    sourceKey: slugify(`${sourceUrl}-${year.label || 'na'}-${semesterLabel || 'na'}-${typeLabel}`),
  };
}

function parseExamQuestions(html, sourceUrl, fallbackCourse) {
  const $ = cheerio.load(html);
  const root = resolveContentRoot($);
  const rawHtml = root.html() || $('body').html() || '';
  const prepared = rawHtml
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<\/li>/gi, '\n');
  const text = cheerio.load(prepared).text();
  const lines = text
    .split('\n')
    .map((line) => normalizeText(line))
    .filter(Boolean);

  const metadata = inferExamMetadata(html, sourceUrl, fallbackCourse);
  const questions = [];
  let current = null;

  const flush = () => {
    if (!current) return;
    const optionKeys = ['A', 'B', 'C', 'D', 'E'];
    const hasAllOptions = optionKeys.every((key) => normalizeText(current.options[key]));
    const correctIdx = optionKeys.indexOf(current.correctLetter);
    if (!hasAllOptions || correctIdx < 0) {
      current = null;
      return;
    }

    const optionPayload = {
      A: current.options.A,
      B: current.options.B,
      C: current.options.C,
      D: current.options.D,
      E: current.options.E,
      correct: current.correctLetter,
    };

    questions.push({
      questionNo: current.number,
      questionText: normalizeText(current.questionText),
      options: optionPayload,
      correctIdx,
      explanation: current.explanation || '',
    });

    current = null;
  };

  for (const line of lines) {
    const questionMatch = line.match(/^(?:soru\s*)?(\d{1,3})[\.\)]\s+(.{8,})$/i);
    if (questionMatch) {
      flush();
      current = {
        number: Number(questionMatch[1]),
        questionText: questionMatch[2],
        options: {},
        correctLetter: null,
        explanation: '',
      };
      continue;
    }

    if (!current) continue;

    const answerMatch = line.match(/^(?:dogru\s+cevap|cevap)\s*:\s*([A-E])(?:[\)\.]|\s|$)/i);
    if (answerMatch) {
      current.correctLetter = answerMatch[1].toUpperCase();
      current.explanation = line;
      continue;
    }

    const inlineOptions = extractOptionsFromText(line);
    if (inlineOptions.length > 0) {
      for (const option of inlineOptions) {
        current.options[option.key] = option.value;
      }
      continue;
    }

    if (/^(aciklama|cozum)\s*:/i.test(line)) {
      current.explanation = line;
      continue;
    }

    const singleOptionMatch = line.match(/^([A-E])[\)\.\-:]\s+(.+)$/);
    if (singleOptionMatch) {
      current.options[singleOptionMatch[1]] = normalizeText(singleOptionMatch[2]);
      continue;
    }

    const lastOptionKey = ['A', 'B', 'C', 'D', 'E']
      .filter((key) => current.options[key])
      .slice(-1)[0];
    if (lastOptionKey && Object.keys(current.options).length > 0 && line.length > 1 && line.length < 240) {
      const nextOptionStarts = /^([A-E])[\)\.\-:]\s+/.test(line);
      if (!nextOptionStarts && !/^(dogru\s+cevap|cevap)\s*:/i.test(line)) {
        current.options[lastOptionKey] = `${current.options[lastOptionKey]} ${line}`.trim();
        continue;
      }
    }

    const optionKeys = ['A', 'B', 'C', 'D', 'E'];
    const nextMissingKey = optionKeys.find((key) => !current.options[key]);
    if (nextMissingKey && Object.keys(current.options).length > 0 && line.length > 1 && line.length < 240) {
      current.options[nextMissingKey] = line;
      continue;
    }

    if (Object.keys(current.options).length === 0 && !/^(dogru\s+cevap|cevap)\s*:/i.test(line)) {
      current.questionText = `${current.questionText} ${line}`.trim();
    }
  }

  flush();

  return {
    metadata,
    questions,
  };
}

async function ensureScraperColumns() {
  await query(`
    ALTER TABLE universities ADD COLUMN IF NOT EXISTS slug VARCHAR(150);
    ALTER TABLE departments ADD COLUMN IF NOT EXISTS slug VARCHAR(200);
    ALTER TABLE departments ADD COLUMN IF NOT EXISTS source_url VARCHAR(500);
    ALTER TABLE courses ADD COLUMN IF NOT EXISTS slug VARCHAR(220);
    ALTER TABLE courses ADD COLUMN IF NOT EXISTS source_url VARCHAR(500);
    ALTER TABLE courses ADD COLUMN IF NOT EXISTS year_number INT;
    ALTER TABLE courses ADD COLUMN IF NOT EXISTS semester VARCHAR(20);
    ALTER TABLE courses ADD COLUMN IF NOT EXISTS year_label VARCHAR(50);
    ALTER TABLE exams ADD COLUMN IF NOT EXISTS source_url VARCHAR(500);
    ALTER TABLE exams ADD COLUMN IF NOT EXISTS source_key VARCHAR(255);
    ALTER TABLE exams ADD COLUMN IF NOT EXISTS title VARCHAR(255);
    ALTER TABLE exams ADD COLUMN IF NOT EXISTS question_count INT DEFAULT 0;
    ALTER TABLE questions ADD COLUMN IF NOT EXISTS source_url VARCHAR(500);
    ALTER TABLE questions ADD COLUMN IF NOT EXISTS source_question_no INT;
    ALTER TABLE questions ADD COLUMN IF NOT EXISTS source_hash VARCHAR(64);
  `);

  await query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_departments_university_name_unique ON departments(university_id, name);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_courses_dept_name_term_unique ON courses(department_id, name, COALESCE(year_number, 0), COALESCE(semester, ''));
    CREATE UNIQUE INDEX IF NOT EXISTS idx_exams_course_identity_unique ON exams(course_id, COALESCE(year, ''), COALESCE(term, ''), COALESCE(type, ''));
    CREATE UNIQUE INDEX IF NOT EXISTS idx_exams_source_key_unique ON exams(source_key);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_questions_source_hash_unique ON questions(source_hash);
  `);
}

async function upsertUniversity(config) {
  const existing = await query('SELECT id FROM universities WHERE name = $1 LIMIT 1', [config.name]);
  if (existing.rows.length) {
    await query(
      'UPDATE universities SET source_url = $2, slug = $3, is_active = true WHERE id = $1',
      [existing.rows[0].id, config.sourceUrl, config.slug]
    );
    return existing.rows[0].id;
  }

  const inserted = await query(
    'INSERT INTO universities (name, source_url, slug, is_active) VALUES ($1, $2, $3, true) RETURNING id',
    [config.name, config.sourceUrl, config.slug]
  );
  return inserted.rows[0].id;
}

async function upsertDepartment(universityId, department) {
  const existing = await query(
    'SELECT id FROM departments WHERE university_id = $1 AND name = $2 LIMIT 1',
    [universityId, department.name]
  );
  if (existing.rows.length) {
    await query(
      'UPDATE departments SET source_url = $2, slug = $3 WHERE id = $1',
      [existing.rows[0].id, department.sourceUrl, slugify(department.name)]
    );
    return existing.rows[0].id;
  }

  const inserted = await query(
    'INSERT INTO departments (university_id, name, source_url, slug) VALUES ($1, $2, $3, $4) RETURNING id',
    [universityId, department.name, department.sourceUrl, slugify(department.name)]
  );
  return inserted.rows[0].id;
}

async function upsertCourse(departmentId, course) {
  const existing = await query(
    `SELECT id FROM courses
     WHERE department_id = $1
       AND name = $2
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
  const existing = await query(
    'SELECT id FROM exams WHERE source_key = $1 LIMIT 1',
    [exam.sourceKey]
  );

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
     WHERE course_id = $1 AND COALESCE(year, '') = COALESCE($2, '') AND COALESCE(term, '') = COALESCE($3, '')
       AND COALESCE(type, '') = COALESCE($4, '')
     LIMIT 1`,
    [courseId, exam.yearLabel, exam.term, exam.type]
  );

  if (fallback.rows.length) {
    await query(
      `UPDATE exams SET source_url = $2, source_key = $3, title = $4 WHERE id = $1`,
      [fallback.rows[0].id, sourceUrl, exam.sourceKey, exam.title]
    );
    return fallback.rows[0].id;
  }

  const inserted = await query(
    `INSERT INTO exams (course_id, year, term, type, source_url, source_key, title, question_count)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 0)
     RETURNING id`,
    [courseId, exam.yearLabel, exam.term, exam.type, sourceUrl, exam.sourceKey, exam.title]
  );
  return inserted.rows[0].id;
}

async function upsertQuestion(examId, examSourceUrl, question) {
  const hashSource = [
    examId,
    question.questionNo,
    normalizeForMatch(question.questionText),
    JSON.stringify(question.options),
  ].join('::');
  const sourceHash = crypto.createHash('sha256').update(hashSource).digest('hex');

  const existing = await query('SELECT id FROM questions WHERE source_hash = $1 LIMIT 1', [sourceHash]);
  if (existing.rows.length) {
    await query(
      `UPDATE questions
       SET exam_id = $2, question_text = $3, options = $4, explanation = $5, source_url = $6, source_question_no = $7
       WHERE id = $1`,
      [
        existing.rows[0].id,
        examId,
        question.questionText,
        JSON.stringify(question.options),
        question.explanation,
        examSourceUrl,
        question.questionNo,
      ]
    );
    return false;
  }

  await query(
    `INSERT INTO questions (exam_id, question_text, options, explanation, source_url, source_question_no, source_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      examId,
      question.questionText,
      JSON.stringify(question.options),
      question.explanation,
      examSourceUrl,
      question.questionNo,
      sourceHash,
    ]
  );
  return true;
}

async function refreshExamQuestionCount(examId) {
  await query(
    `UPDATE exams
     SET question_count = (SELECT COUNT(*)::int FROM questions WHERE exam_id = $1)
     WHERE id = $1`,
    [examId]
  );
}

async function scrapeCourse(course) {
  const courseHtml = await fetchHtml(course.sourceUrl);
  const primaryExam = parseExamQuestions(courseHtml, course.sourceUrl, course);
  const links = findExamLinks(courseHtml, course.sourceUrl);

  const exams = [];
  if (primaryExam.questions.length > 0) {
    exams.push({
      sourceUrl: course.sourceUrl,
      metadata: primaryExam.metadata,
      questions: primaryExam.questions,
    });
  }

  for (const link of links) {
    await sleep(REQUEST_DELAY_MS);
    try {
      const html = await fetchHtml(link.url);
      const examResult = parseExamQuestions(html, link.url, course);
      if (examResult.questions.length === 0) continue;
      exams.push({
        sourceUrl: link.url,
        metadata: examResult.metadata,
        questions: examResult.questions,
      });
    } catch (error) {
      // Keep scraping even if a child exam page fails.
    }
  }

  const seen = new Set();
  return exams.filter((exam) => {
    const key = exam.metadata.sourceKey;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function runLolonoloScraper() {
  await migrateV2();
  await ensureScraperColumns();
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
    errors: [],
  };

  for (const universityConfig of selectedUniversities) {
    const universityId = await upsertUniversity(universityConfig);
    summary.universities += 1;

    const seededDepartments = (seeds[universityConfig.key]?.departments || []).filter((department) => {
      if (!FILTER_DEPARTMENT) return true;
      return normalizeForMatch(department.name).includes(normalizeForMatch(FILTER_DEPARTMENT));
    });

    console.log(`[scraper] ${universityConfig.key}: ${seededDepartments.length} department seed(s)`);
    for (const seededDepartment of seededDepartments) {
      const department = {
        name: cleanDepartmentName(seededDepartment.name, seededDepartment.url),
        sourceUrl: seededDepartment.url,
      };
      const departmentId = await upsertDepartment(universityId, department);
      summary.departments += 1;
      console.log(`[scraper] department -> ${department.name}`);

      try {
        await sleep(REQUEST_DELAY_MS);
        const departmentHtml = await fetchHtml(department.sourceUrl);
        const courses = extractDepartmentCourses(departmentHtml, department.sourceUrl);
        console.log(`[scraper] ${department.name}: ${courses.length} course(s)`);

        for (const course of courses) {
          const courseId = await upsertCourse(departmentId, course);
          summary.courses += 1;

          try {
            await sleep(REQUEST_DELAY_MS);
            const exams = await scrapeCourse(course);
            if (exams.length > 0) console.log(`[scraper] course -> ${course.name}: ${exams.length} exam(s)`);
            for (const exam of exams) {
              const examId = await upsertExam(courseId, exam.metadata, exam.sourceUrl);
              summary.exams += 1;

              for (const question of exam.questions) {
                const inserted = await upsertQuestion(examId, exam.sourceUrl, question);
                if (inserted) {
                  summary.questionsInserted += 1;
                } else {
                  summary.questionsUpdated += 1;
                }
              }

              await refreshExamQuestionCount(examId);
            }
          } catch (error) {
            summary.errors.push(`Course ${course.name}: ${error.message}`);
          }
        }
      } catch (error) {
        summary.errors.push(`Department ${department.name}: ${error.message}`);
      }
    }
  }

  return summary;
}

module.exports = {
  EXAM_TYPE_LABELS,
  UNIVERSITY_CONFIG,
  cleanDepartmentName,
  detectExamTypeKey,
  detectSemesterKey,
  extractDepartmentCourses,
  findExamLinks,
  formatSemesterLabel,
  inferExamMetadata,
  parseAcademicYear,
  parseExamQuestions,
  runLolonoloScraper,
};


