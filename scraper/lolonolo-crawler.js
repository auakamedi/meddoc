const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cheerio = require('cheerio');
const { CourseSchema, ExamSchema, QuestionSchema } = require('./schemas');
const {
    slugify,
    toAsciiSearchText,
    normalizeSemesterLabel,
    buildYearLabel,
    normalizeExamType,
    normalizeAcademicYear,
    cleanInlineQuestionText,
    buildExamTitle
} = require('./normalize');
const { canonicalizeDepartmentSeeds, normalizeSeedText } = require('./seed-canonicalizer');
const { createScraperHttpClient } = require('./http-client');

function textOf(node) {
    return normalizeSeedText(node.text());
}

function hashText(value) {
    return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

function loadCanonicalSeeds(filePath = path.join(__dirname, 'department-seeds.generated.json')) {
    const payload = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return canonicalizeDepartmentSeeds(payload.seeds || []);
}

function extractContentRoot($) {
    return $('.entry-content').first().length
        ? $('.entry-content').first()
        : $('main').first().length
            ? $('main').first()
            : $('body');
}

function isLikelyCourseUrl(seed, href, label) {
    try {
        const candidate = new URL(href);
        const seedUrl = new URL(seed.department_url);
        const blockedLabels = [
            'oturum ac',
            'auzef',
            'aof',
            'ata-aof',
            'segem',
            'iletisim formu',
            'ana sayfa',
            'indir',
            'uygulamam',
            'lolonolo',
            'ogrenci dostu',
            'basvuru',
            'rehber',
            'duyuru'
        ];
        const loweredLabel = toAsciiSearchText(normalizeSeedText(label));
        if (blockedLabels.some((item) => loweredLabel.includes(item))) return false;
        if (candidate.hostname !== seedUrl.hostname) return false;

        const seedPrefix = `/${seedUrl.pathname.split('/').filter(Boolean)[0]}/`;
        if (!candidate.pathname.startsWith(seedPrefix)) return false;
        if (candidate.pathname === seedUrl.pathname) return false;
        if (candidate.pathname.includes('/wp-')) return false;
        if (candidate.pathname.split('/').filter(Boolean).length !== 2) return false;
        return true;
    } catch {
        return false;
    }
}

function parseDepartmentPage(html, seed) {
    const $ = cheerio.load(html);
    const pageTitle = textOf($('h1').first()) || seed.department_name;
    const normalizedPageTitle = pageTitle
        .replace(/\s*\(\s*/g, ' (')
        .replace(/\s+\)/g, ')')
        .replace(/\s{2,}/g, ' ')
        .trim();
    const courses = [];
    const seen = new Set();

    $('table').each((_, table) => {
        const $table = $(table);
        const firstRowText = textOf($table.find('tr').first());
        const yearMatch = firstRowText.match(/(\d+)\.\s*(?:yil|yıl|sinif|sınıf)/i);
        if (!yearMatch) return;

        const currentYearNumber = Number(yearMatch[1]);
        let currentSemester = null;

        $table.find('tr').each((__, row) => {
            const $row = $(row);
            const rowText = textOf($row);
            if (!rowText) return;

            const semester = normalizeSemesterLabel(rowText);
            if (semester && $row.find('a').length === 0) {
                currentSemester = semester;
                return;
            }

            if (!currentSemester) return;

            $row.find('a').each((___, anchor) => {
                const href = $(anchor).attr('href');
                const label = textOf($(anchor));
                if (!href || !label) return;
                if (!/^https?:\/\//i.test(href)) return;
                if (!isLikelyCourseUrl(seed, href, label)) return;

                const yearLabel = buildYearLabel(currentYearNumber, currentSemester);
                if (!yearLabel) return;

                const record = CourseSchema.parse({
                    course_name: label,
                    course_slug: slugify(label),
                    course_url: href.endsWith('/') ? href : `${href}/`,
                    year_number: currentYearNumber,
                    semester: currentSemester,
                    year_label: yearLabel
                });

                const key = `${record.course_url}::${record.year_label}`;
                if (seen.has(key)) return;
                seen.add(key);
                courses.push(record);
            });
        });
    });

    return {
        department: {
            ...seed,
            department_name: normalizedPageTitle,
            department_slug: slugify(normalizedPageTitle.replace(/\(.*?\)/g, '').trim() || seed.department_name)
        },
        page_title: normalizedPageTitle,
        courses
    };
}

function parseCoursePage(html) {
    const $ = cheerio.load(html);
    const root = extractContentRoot($);
    const exams = [];
    const seen = new Set();

    root.find('a').each((_, anchor) => {
        const href = $(anchor).attr('href');
        const label = textOf($(anchor));
        if (!href || !label || !/^https?:\/\//i.test(href)) return;

        const type = normalizeExamType(label);
        const year = normalizeAcademicYear(label);
        if (!year || type === 'diger') return;

        const title = buildExamTitle(label, year.exam_year_label);
        const record = ExamSchema.parse({
            exam_name: cleanInlineQuestionText(label),
            exam_url: href.endsWith('/') ? href : `${href}/`,
            exam_year_label: year.exam_year_label,
            exam_type: type,
            title
        });

        const key = `${record.exam_url}::${record.title}`;
        if (seen.has(key)) return;
        seen.add(key);
        exams.push(record);
    });

    return {
        page_title: textOf($('h1').first()),
        exams
    };
}

function parseExamPage(html) {
    const text = cheerio.load(html).text().replace(/\r/g, '');
    const startMatch = text.match(/(?:^|\n)\s*1\.\s[\s\S]{0,800}?\n\s*A[).:-]/u);
    const trimmedText = startMatch ? text.slice(startMatch.index).trim() : text;
    const questions = [];
    const regex = /(?:^|\n)\s*(\d+)\.\s*(.+?)\n\s*A[).:-]\s*(.+?)\n\s*B[).:-]\s*(.+?)\n\s*C[).:-]\s*(.+?)\n\s*D[).:-]\s*(.+?)\n\s*E[).:-]\s*(.+?)\n\s*(?:Doğru Cevap|Dogru Cevap|Cevap)\s*[:：-]?\s*([A-E])/gisu;

    let match;
    while ((match = regex.exec(trimmedText)) !== null) {
        const payload = QuestionSchema.parse({
            question_no: Number(match[1]),
            question_text: cleanInlineQuestionText(normalizeSeedText(match[2])),
            option_a: cleanInlineQuestionText(normalizeSeedText(match[3])),
            option_b: cleanInlineQuestionText(normalizeSeedText(match[4])),
            option_c: cleanInlineQuestionText(normalizeSeedText(match[5])),
            option_d: cleanInlineQuestionText(normalizeSeedText(match[6])),
            option_e: cleanInlineQuestionText(normalizeSeedText(match[7])),
            correct_option: String(match[8]).toUpperCase()
        });

        questions.push({
            ...payload,
            source_hash: hashText(`${payload.question_no}|${payload.question_text}|${payload.correct_option}`)
        });
    }

    return { questions };
}

async function crawlDepartment(seed, options = {}) {
    const http = options.http || createScraperHttpClient(options);
    const html = await http.fetchHtml(seed.department_url);
    return parseDepartmentPage(html, seed);
}

async function crawlCourse(course, options = {}) {
    const http = options.http || createScraperHttpClient(options);
    const html = await http.fetchHtml(course.course_url);
    return parseCoursePage(html, course);
}

async function crawlExam(exam, options = {}) {
    const http = options.http || createScraperHttpClient(options);
    const html = await http.fetchHtml(exam.exam_url);
    return parseExamPage(html, exam);
}

module.exports = {
    loadCanonicalSeeds,
    parseDepartmentPage,
    parseCoursePage,
    parseExamPage,
    crawlDepartment,
    crawlCourse,
    crawlExam,
    hashText
};
