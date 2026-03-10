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
    return $('#cm-primary article').first().length
        ? $('#cm-primary article').first()
        : $('.entry-content').first().length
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

function isLikelyExamUrlForCourse(course, href, label) {
    try {
        const pathname = new URL(href).pathname.toLowerCase();
        const courseSlug = String(course?.course_slug || '').toLowerCase();
        const courseNameAscii = toAsciiSearchText(course?.course_name || '');
        const labelAscii = toAsciiSearchText(label);

        if (!courseSlug && !courseNameAscii) return false;
        if (pathname.includes(courseSlug)) return true;
        if (courseNameAscii && labelAscii.includes(courseNameAscii)) return true;

        const slugTokens = courseSlug.split('-').filter((token) => token.length >= 4);
        const matchedTokens = slugTokens.filter((token) => pathname.includes(token) || labelAscii.includes(token));
        return matchedTokens.length >= Math.min(2, slugTokens.length) && matchedTokens.length > 0;
    } catch {
        return false;
    }
}

function parseCoursePage(html, course) {
    const $ = cheerio.load(html);
    const root = extractContentRoot($);
    const exams = [];
    const seen = new Set();

    root.find('a').each((_, anchor) => {
        const href = $(anchor).attr('href');
        const label = textOf($(anchor));
        if (!href || !label || !/^https?:\/\//i.test(href)) return;
        if (!isLikelyExamUrlForCourse(course, href, label)) return;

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
    const text = cheerio.load(html).text().replace(/\r/g, '').replace(/\u00a0/g, ' ');
    const startMatch = text.match(/(?:^|\n)\s*1\.\s/u);
    const trimmedText = startMatch ? text.slice(startMatch.index).trim() : text.trim();
    const blocks = trimmedText
        .split(/\n(?=\s*\d+\.\s)/u)
        .map((part) => part.trim())
        .filter(Boolean);
    const questions = [];

    for (const block of blocks) {
        const numberMatch = block.match(/^(\d+)\.\s*/u);
        if (!numberMatch) continue;

        const questionNo = Number(numberMatch[1]);
        const body = block.slice(numberMatch[0].length).trim();
        const answerMatch = body.match(/(?:Doğru Cevap|Dogru Cevap|Cevap)\s*[:：-]?\s*([A-E])\s*$/iu);
        if (!answerMatch) continue;

        const correctOption = String(answerMatch[1]).toUpperCase();
        const withoutAnswer = body.slice(0, answerMatch.index).trim();
        const optionMatches = [...withoutAnswer.matchAll(/(?:^|\n)\s*([A-E])[).:-]\s*(.+?)(?=(?:\n\s*[A-E][).:-])|$)/gsu)];
        if (optionMatches.length !== 5) continue;

        const questionText = withoutAnswer.slice(0, optionMatches[0].index).trim();
        if (!questionText) continue;

        const optionMap = {};
        for (const match of optionMatches) {
            optionMap[match[1].toUpperCase()] = cleanInlineQuestionText(normalizeSeedText(match[2]));
        }

        if (!optionMap.A || !optionMap.B || !optionMap.C || !optionMap.D || !optionMap.E) continue;

        const payload = QuestionSchema.parse({
            question_no: questionNo,
            question_text: cleanInlineQuestionText(normalizeSeedText(questionText)),
            option_a: optionMap.A,
            option_b: optionMap.B,
            option_c: optionMap.C,
            option_d: optionMap.D,
            option_e: optionMap.E,
            correct_option: correctOption
        });

        questions.push({
            ...payload,
            source_hash: hashText(`${payload.question_no}|${payload.question_text}|${payload.correct_option}`)
        });
    }

    return { questions };
}

function parseExamPageDom(html) {
    const $ = cheerio.load(html);
    const questions = [];

    $('.hdq_question').each((_, node) => {
        const $question = $(node);
        const headingText = normalizeSeedText($question.find('.hdq_question_heading').first().text()).trim();
        if (!headingText) return;

        const headingMatch = headingText.match(/^#?\s*(\d+)\.\s*(.+)$/u);
        const questionNo = headingMatch ? Number(headingMatch[1]) : null;
        const questionText = cleanInlineQuestionText(normalizeSeedText(headingMatch ? headingMatch[2] : headingText));
        if (!questionNo || !questionText) return;

        const optionMap = {};
        let correctOption = null;

        $question.find('.hdq_label_answer').each((__, labelNode) => {
            const $label = $(labelNode);
            const input = $label.find('input').first();
            const inputTitle = normalizeSeedText(input.attr('title') || '');
            const spanText = normalizeSeedText($label.find('span').last().text() || '');
            const rawText = inputTitle || spanText;
            const optionMatch = rawText.match(/^([A-E])[).:-]\s*(.+)$/u);
            if (!optionMatch) return;

            const letter = String(optionMatch[1]).toUpperCase();
            const optionText = cleanInlineQuestionText(normalizeSeedText(optionMatch[2]));
            if (!optionText) return;

            optionMap[letter] = optionText;
            if (String(input.attr('value') || '').trim() === '1') {
                correctOption = letter;
            }
        });

        if (!correctOption) {
            const answerText = normalizeSeedText($question.find('.hdq_question_after_text').text()).trim();
            const answerMatch = answerText.match(/(?:Dogru Cevap|Doğru Cevap|Cevap)\s*[:：-]?\s*([A-E])[).:-]?\s*(.+)?$/iu);
            if (answerMatch) {
                correctOption = String(answerMatch[1]).toUpperCase();
            }
        }

        if (!optionMap.A || !optionMap.B || !optionMap.C || !optionMap.D || !optionMap.E) return;
        if (!correctOption || !optionMap[correctOption]) return;

        const payload = QuestionSchema.parse({
            question_no: questionNo,
            question_text: questionText,
            option_a: optionMap.A,
            option_b: optionMap.B,
            option_c: optionMap.C,
            option_d: optionMap.D,
            option_e: optionMap.E,
            correct_option: correctOption
        });

        questions.push({
            ...payload,
            source_hash: hashText(`${payload.question_no}|${payload.question_text}|${payload.correct_option}`)
        });
    });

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
    return parseExamPageDom(html, exam);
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
