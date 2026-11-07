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
const { canonicalizeDepartmentSeeds, decodeMojibake, normalizeSeedText } = require('./seed-canonicalizer');
const { createScraperHttpClient } = require('./http-client');

function textOf(node) {
    return normalizeSeedText(extractReadableText(node));
}

function extractReadableText(node) {
    const blockTags = new Set([
        'address', 'article', 'aside', 'blockquote', 'div', 'dl', 'dt', 'dd',
        'fieldset', 'figcaption', 'figure', 'footer', 'form',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
        'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre',
        'section', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul'
    ]);

    const parts = [];

    function visit(current) {
        if (!current) return;

        if (Array.isArray(current)) {
            for (const item of current) visit(item);
            return;
        }

        if (current.cheerio) {
            visit(current.toArray());
            return;
        }

        if (current.type === 'text') {
            parts.push(current.data || '');
            return;
        }

        if (current.type !== 'tag' && current.type !== 'root') {
            return;
        }

        const tagName = String(current.name || '').toLowerCase();
        if (tagName === 'br' || blockTags.has(tagName)) {
            parts.push('\n');
        }

        for (const child of current.children || []) {
            visit(child);
        }

        if (blockTags.has(tagName)) {
            parts.push('\n');
        }
    }

    visit(node);

    return parts.join(' ')
        .replace(/\r/g, '')
        .replace(/\u00a0/g, ' ')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n[ \t]+/g, '\n')
        .replace(/\n{2,}/g, '\n')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
}

function hashText(value) {
    return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

function normalizeQuestionLikeText(value) {
    return cleanInlineQuestionText(
        decodeMojibake(value)
            .normalize('NFKC')
            .replace(/\u00a0/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
    );
}

function loadCanonicalSeeds(filePath = path.join(__dirname, 'department-seeds.generated.json')) {
    const payload = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return canonicalizeDepartmentSeeds(payload.seeds || []);
}

function extractContentRoot($) {
    return require('./live-discovery').contentRoot($);
}

function getResponseFinalUrl(response, fallbackUrl = '') {
    return String(
        response?.request?.res?.responseUrl
        || response?.request?.path
        || response?.config?.url
        || fallbackUrl
        || ''
    ).trim();
}

function buildQuestionPayload(questionNo, questionText, optionMap, correctOption) {
    if (!questionNo || !questionText) return null;
    if (!optionMap.A || !optionMap.B || !optionMap.C || !optionMap.D) return null;
    if (!correctOption || !optionMap[correctOption]) return null;

    const payload = QuestionSchema.parse({
        question_no: questionNo,
        question_text: normalizeQuestionLikeText(questionText),
        option_a: optionMap.A,
        option_b: optionMap.B,
        option_c: optionMap.C,
        option_d: optionMap.D,
        option_e: optionMap.E || null,
        correct_option: correctOption
    });

    return {
        ...payload,
        source_hash: hashText(`${payload.question_no}|${payload.question_text}|${payload.correct_option}`)
    };
}

function inferCorrectOption(optionMap, answerText) {
    const normalizedAnswer = normalizeQuestionLikeText(answerText);
    if (!normalizedAnswer) return null;

    const exactMatches = Object.entries(optionMap).filter(([, value]) => toAsciiSearchText(value) === toAsciiSearchText(normalizedAnswer));
    if (exactMatches.length === 1) return exactMatches[0][0];
    if (exactMatches.length > 1) return null;
    const letterMatch = normalizedAnswer.match(/^([A-Ea-e])(?:\s*[-.)]\s*[\s\S]*|\s*)$/u);
    if (letterMatch) {
        const letter = String(letterMatch[1]).toUpperCase();
        if (optionMap[letter]) return letter;
    }

    const answerNeedle = toAsciiSearchText(normalizedAnswer);
    if (!answerNeedle) return null;

    const exactMatch = Object.entries(optionMap).find(([, value]) => toAsciiSearchText(value) === answerNeedle);
    if (exactMatch) return exactMatch[0];

    const containsMatches = Object.entries(optionMap).filter(([, value]) => {
        const haystack = toAsciiSearchText(value);
        return haystack.includes(answerNeedle) || answerNeedle.includes(haystack);
    });
    return containsMatches.length === 1 ? containsMatches[0][0] : null;
}

function extractStructuredOptionMap(text) {
    const optionMatches = [...text.matchAll(/(?:^|\s)([A-Ea-e])\s*[-.)]+\s*(.+?)(?=(?:\s+[A-Ea-e]\s*[-.)]+\s*)|$)/gsu)];
    const finalMatches = optionMatches.length >= 5 ? optionMatches.slice(-5) : optionMatches;
    if (finalMatches.length < 4 || finalMatches.length > 5) return null;

    const optionMap = {};
    for (const optionMatch of finalMatches) {
        optionMap[String(optionMatch[1]).toUpperCase()] = normalizeQuestionLikeText(optionMatch[2]);
    }

    if (!optionMap.A || !optionMap.B || !optionMap.C || !optionMap.D) return null;
    return {
        optionMap,
        firstOptionIndex: finalMatches[0].index
    };
}

function parseTableQuestionRows(html) {
    const $ = cheerio.load(html);
    const questions = [];
    let fallbackQuestionNo = 0;

    extractContentRoot($).find('tr').each((_, row) => {
        const cell = $(row).find('td').first();
        if (!cell.length) return;

        const rawText = normalizeSeedText(extractReadableText(cell))
            .replace(/\r/g, '')
            .replace(/\u00a0/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        if (!rawText || !/(?:Doğru Cevap|Dogru Cevap|Cevap)/iu.test(rawText)) return;

        const answerMatch = rawText.match(/(?:Doğru Cevap|Dogru Cevap|Cevap)\s*[:：-]?\s*([\s\S]+)$/iu);
        if (!answerMatch) return;

        const answerText = normalizeQuestionLikeText(answerMatch[1]);
        const body = rawText.slice(0, answerMatch.index).trim();
        const questionMatch = body.match(/^(\d+)\s*[-.)]?\s*([\s\S]*)$/u);
        const questionNo = questionMatch ? Number(questionMatch[1]) : ++fallbackQuestionNo;
        const bodyText = questionMatch ? String(questionMatch[2] || '').trim() : body;
        const optionResult = extractStructuredOptionMap(bodyText);
        if (!optionResult) return;

        const questionText = bodyText.slice(0, optionResult.firstOptionIndex).replace(/\s+/g, ' ').trim();
        const correctOption = inferCorrectOption(optionResult.optionMap, answerText);
        const payload = buildQuestionPayload(questionNo, questionText, optionResult.optionMap, correctOption);
        if (payload) {
            questions.push(payload);
        }
    });

    return { questions };
}

function isAnswerOnlyPage(html) {
    const $ = cheerio.load(html);
    const root = extractContentRoot($);
    const text = extractReadableText(root).replace(/\s+/g, ' ').trim();
    const answerMarkers = (text.match(/(?:Doğru Cevap|Dogru Cevap|Cevap)\s*[:：-]/gi) || []).length;
    const optionMarkers = (text.match(/\b[A-Ea-e]\s*[-.)]/g) || []).length;
    const questionMarkers = (text.match(/(?:^|\s)\d{1,3}\s*[.)]/g) || []).length;
    const answerHeadings = root.find('h1, h2, h3, h4, h5, h6, strong, b').filter((_, element) => {
        const headingText = extractReadableText($(element)).replace(/\s+/g, ' ').trim();
        return /(?:Doğru Cevap|Dogru Cevap|Cevap)\s*[:：-]/i.test(headingText);
    }).length;
    const tableRows = root.find('table tr').length;
    const sparseOptionMarkers = optionMarkers <= Math.max(2, Math.floor(answerMarkers / 8));
    return sparseOptionMarkers && (
        (answerMarkers >= 3 && questionMarkers >= 3) ||
        (answerHeadings >= 3 && tableRows >= 3)
    );
}

function normalizeExamSearchQuery(exam) {
    const stripNoise = (value) => String(value || '')
        .replace(/\b(sorulari online|online|deneme sinavi|sorulari|sorular)\b/giu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const rawQuery = cleanInlineQuestionText(normalizeSeedText(exam?.title || exam?.exam_name || '')).trim();
    const asciiTitleQuery = stripNoise(toAsciiSearchText(rawQuery));
    const slugQuery = (() => {
        try {
            const slug = new URL(exam.exam_url).pathname.split('/').filter(Boolean).pop() || '';
            return stripNoise(toAsciiSearchText(slug.replace(/-/g, ' ')).replace(/\b(wp_quiz)\b/giu, ' '));
        } catch {
            return '';
        }
    })();

    if (String(exam?.exam_url || '').includes('/wp_quiz/') && slugQuery) {
        return slugQuery;
    }

    if (rawQuery) {
        return asciiTitleQuery || rawQuery;
    }

    return slugQuery;
}

function scoreSearchCandidate(candidate, query, exam) {
    const titleText = toAsciiSearchText(candidate.title || '');
    const queryTokens = toAsciiSearchText(query).split(' ').filter((token) => token.length >= 3);
    const slugTokens = (() => {
        try {
            return new URL(exam.exam_url).pathname.split('/').filter(Boolean).join(' ').split(/[\s/-]+/).filter((token) => token.length >= 3);
        } catch {
            return [];
        }
    })();
    const uniqueTokens = [...new Set([...queryTokens, ...slugTokens])];
    return uniqueTokens.reduce((score, token) => score + (titleText.includes(token) ? 1 : 0), 0);
}

async function resolveWordpressExamHtml(exam, http) {
    const queryText = normalizeExamSearchQuery(exam);
    if (!queryText) return null;

    try {
        const searchHtml = await http.fetchHtml(`https://lolonolo.com/?s=${encodeURIComponent(queryText)}`);
        const $ = cheerio.load(searchHtml);
        const candidates = [];

        $('article').each((_, node) => {
            const link = $(node).find('h2 a, h3 a, .cm-entry-title a').first();
            if (!link.length) return;
            const href = String(link.attr('href') || '').trim();
            const title = normalizeSeedText(link.text()).trim();
            if (!href || href.includes('/wp_quiz/')) return;
            candidates.push({
                title,
                url: href,
                score: scoreSearchCandidate({ title }, queryText, exam)
            });
        });

        const candidate = candidates.sort((left, right) => right.score - left.score)[0];
        if (!candidate || candidate.score < 2) return null;

        const html = await http.fetchHtml(candidate.url);
        return {
            html,
            sourceUrl: candidate.url,
            sourceId: null
        };
    } catch {
        return null;
    }
}

const DEPARTMENT_URL_ALIASES = {
    'https://lolonolo.com/anadolu-aof/aof-tarim-technolojisi-onlisans/': 'https://lolonolo.com/anadolu-aof/aof-tarim-teknolojisi-onlisans/',
    'https://lolonolo.com/auzef/uluslararasi-trade-ve-lojistik-yonetimi-lisans-app/': 'https://lolonolo.com/category/uluslararasi-ticaret-ve-lojistik-yonetimi/'
};

function normalizeDepartmentUrl(url) {
    const normalized = String(url || '').trim();
    return DEPARTMENT_URL_ALIASES[normalized] || normalized;
}

function createCourseRecord(courseName, courseUrl, yearNumber, semester) {
    const yearLabel = buildYearLabel(yearNumber, semester);
    if (!yearLabel) return null;
    const normalizedCourseName = normalizeSeedText(courseName)
        .replace(/([a-zçğıöşü])([A-ZÇĞİÖŞÜ])/g, '$1 $2')
        .replace(/\s{2,}/g, ' ')
        .trim();

    return CourseSchema.parse({
        course_name: normalizedCourseName,
        course_slug: slugify(normalizedCourseName),
        course_url: courseUrl.endsWith('/') ? courseUrl : `${courseUrl}/`,
        year_number: yearNumber,
        semester,
        year_label: yearLabel
    });
}

function addCourseRecord(courses, seen, record) {
    if (!record) return;
    const key = `${record.course_url}::${record.year_label}`;
    if (seen.has(key)) return;
    seen.add(key);
    courses.push(record);
}

function is404LikePage($, pageTitle) {
    const titleText = textOf($('title').first());
    const h1Text = textOf($('h1').first());
    const rootText = toAsciiSearchText(extractContentRoot($).text()).slice(0, 4000);
    const haystack = toAsciiSearchText(`${titleText} ${h1Text} ${pageTitle || ''} ${rootText}`);
    const markers = ['404', 'sayfa bulunamadi', 'page not found', 'aradiginiz sayfa', 'uzgunuz'];
    return markers.some((marker) => haystack.includes(marker))
        || (!h1Text && titleText.includes('Deneme Sınavları') && haystack.includes('ana sayfa'));
}

function inferFallbackTerm(seed, label, index) {
    const departmentName = toAsciiSearchText(seed.department_name || '');
    const labelText = toAsciiSearchText(label || '');

    if (/(^| )2($| )| ii\b/.test(labelText)) {
        return { yearNumber: 1, semester: 'bahar' };
    }

    if (departmentName.includes('ataturk ilkeleri') || departmentName.includes('yabanci dil') || departmentName.includes('turk dili')) {
        return { yearNumber: 1, semester: 'guz' };
    }

    if (/(^| )1($| )| i\b/.test(labelText)) {
        return { yearNumber: 1, semester: 'guz' };
    }

    return {
        yearNumber: 1,
        semester: index % 2 === 0 ? 'guz' : 'bahar'
    };
}

function scoreDepartmentCourseCandidate(seed, href, label) {
    const tokenBlocklist = new Set([
        'anadolu',
        'ataturk',
        'auzef',
        'aof',
        'ataaof',
        'lisans',
        'onlisans',
        've',
        'fakultesi',
        'universitesi',
        'universite',
        'programi',
        'bolumu',
        'bolum',
        'dersler',
        'tum'
    ]);
    const nameTokens = toAsciiSearchText(seed.department_name || '')
        .split(' ')
        .filter((token) => token.length >= 4 && !tokenBlocklist.has(token));
    const urlTokens = toAsciiSearchText(seed.department_url || '')
        .split(' ')
        .filter((token) => token.length >= 4 && !tokenBlocklist.has(token));
    const tokens = [...new Set([...nameTokens, ...urlTokens])];
    const haystack = toAsciiSearchText(`${label} ${href}`);
    return tokens.reduce((total, token) => total + (haystack.includes(token) ? 1 : 0), 0);
}

function matchesDepartmentCoreToken(seed, href, label) {
    const coreBlocklist = new Set([
        'anadolu',
        'ataturk',
        'auzef',
        'aof',
        'ataaof',
        'lisans',
        'onlisans',
        'universite',
        'universitesi',
        'fakultesi',
        'bolum',
        'bolumu',
        'programi',
        'yonetimi',
        'uluslararasi',
        'uzaktan'
    ]);
    const tokens = [
        ...toAsciiSearchText(seed.department_name || '').split(' '),
        ...toAsciiSearchText(seed.department_url || '').split(' ')
    ].filter((token) => token.length >= 4 && !coreBlocklist.has(token));
    const haystack = toAsciiSearchText(`${label} ${href}`);
    return [...new Set(tokens)].some((token) => haystack.includes(token));
}

function isLikelyDirectQuizCourseUrl(seed, href, label) {
    try {
        const candidate = new URL(href);
        const seedUrl = new URL(seed.department_url);
        const loweredLabel = toAsciiSearchText(normalizeSeedText(label));

        if (candidate.hostname !== seedUrl.hostname) return false;
        if (candidate.pathname === seedUrl.pathname) return false;
        if (candidate.pathname.includes('/wp-')) return false;
        if (!/^\/20\d{2}\/\d{2}\/\d{2}\//.test(candidate.pathname)) return false;
        if (normalizeAcademicYear(label) || normalizeExamType(label) !== 'diger') return false;
        if (loweredLabel === 'read more') return false;
        if (/^\d{1,2}\s+[a-z]+(?:\s+\d{4})?$/.test(loweredLabel)) return false;
        if (loweredLabel.includes('sorulari') || loweredLabel.includes('cikmis sorular')) return false;
        return true;
    } catch {
        return false;
    }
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
            'duyuru',
            'tag',
            'etiket'
        ];
        const loweredLabel = toAsciiSearchText(normalizeSeedText(label));
        if (blockedLabels.some((item) => loweredLabel.includes(item))) return false;
        if (candidate.hostname !== seedUrl.hostname) return false;

        const seedPrefix = `/${seedUrl.pathname.split('/').filter(Boolean)[0]}/`;
        if (!candidate.pathname.startsWith(seedPrefix)) return false;
        if (candidate.pathname === seedUrl.pathname) return false;
        if (candidate.pathname.includes('/wp-')) return false;
        if (candidate.pathname.includes('/tag/')) return false;
        if (normalizeAcademicYear(label) || normalizeExamType(label) !== 'diger') return false;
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
    const cleanedDepartmentTitle = normalizedPageTitle
        .replace(/^(?:A[öo]f|Ata[- ]A[öo]f|Auzef)\s*/i, '')
        .trim();
    const courses = [];
    const seen = new Set();
    const contentRoot = extractContentRoot($);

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
                addCourseRecord(courses, seen, createCourseRecord(label, href, currentYearNumber, currentSemester));
            });
        });
    });

    if (courses.length === 0) {
        const pageLooksMissing = is404LikePage($, normalizedPageTitle);
        const fallbackCandidates = [];
        const fallbackRoot = $('body');

        fallbackRoot.find('a').each((index, anchor) => {
            const href = $(anchor).attr('href');
            const label = textOf($(anchor));
            if (!href || !label || !/^https?:\/\//i.test(href)) return;

            const strictCourse = isLikelyCourseUrl(seed, href, label);
            const categoryCourse = isLikelyCategoryCourseUrl(seed, href, label);
            const fallbackCourse = isLikelyFallbackCourseUrl(seed, href, label);
            const directQuizCourse = isLikelyDirectQuizCourseUrl(seed, href, label);
            if (!strictCourse && !categoryCourse && !fallbackCourse && !directQuizCourse) return;

            const score = scoreDepartmentCourseCandidate(seed, href, label);
            if (pageLooksMissing && score < 2) return;
            if (!pageLooksMissing && fallbackCourse && score === 0) return;
            if (!pageLooksMissing && categoryCourse && score === 0) return;
            if (!pageLooksMissing && categoryCourse && !matchesDepartmentCoreToken(seed, href, label)) return;

            const term = inferFallbackTerm(seed, label, index);
            const record = createCourseRecord(label, href, term.yearNumber, term.semester);
            if (!record) return;

            fallbackCandidates.push({ record, score });
        });

        fallbackCandidates
            .sort((left, right) => right.score - left.score || left.record.course_name.localeCompare(right.record.course_name, 'tr'))
            .forEach((candidate) => addCourseRecord(courses, seen, candidate.record));
    }

    return {
        department: {
            ...seed,
            department_name: cleanedDepartmentTitle || normalizedPageTitle,
            department_slug: slugify((cleanedDepartmentTitle || normalizedPageTitle).replace(/\(.*?\)/g, '').trim() || seed.department_name)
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

function isLikelyCategoryCourseUrl(seed, href, label) {
    try {
        const candidate = new URL(href);
        const seedUrl = new URL(seed.department_url);
        const loweredLabel = toAsciiSearchText(normalizeSeedText(label));

        if (candidate.hostname !== seedUrl.hostname) return false;
        if (!candidate.pathname.startsWith('/category/')) return false;
        if (candidate.pathname === seedUrl.pathname) return false;
        if (candidate.pathname.includes('/page/')) return false;
        if (candidate.pathname.includes('/wp-')) return false;
        if (normalizeAcademicYear(label) || normalizeExamType(label) !== 'diger') return false;
        if (loweredLabel === 'read more' || loweredLabel.startsWith('sayfa ')) return false;
        if (['auzef', 'aof', 'ata-aof', 'anadolu aof'].includes(loweredLabel)) return false;
        return true;
    } catch {
        return false;
    }
}

function isLikelyFallbackCourseUrl(seed, href, label) {
    try {
        const candidate = new URL(href);
        const seedUrl = new URL(seed.department_url);
        if (seedUrl.pathname.startsWith('/category/') || seedUrl.pathname.startsWith('/tag/')) return false;

        if (candidate.hostname !== seedUrl.hostname) return false;
        if (candidate.pathname === seedUrl.pathname) return false;
        if (candidate.pathname.includes('/wp-')) return false;
        if (candidate.pathname.includes('/tag/')) return false;
        if (normalizeAcademicYear(label) || normalizeExamType(label) !== 'diger') return false;

        const seedPrefix = `/${seedUrl.pathname.split('/').filter(Boolean)[0]}/`;
        if (!candidate.pathname.startsWith(seedPrefix)) return false;
        if (candidate.pathname.split('/').filter(Boolean).length !== 2) return false;
        return true;
    } catch {
        return false;
    }
}

function isLikelyExamCandidate(course, href, label) {
    try {
        const candidate = new URL(href);
        const courseUrl = new URL(course.course_url);
        const labelText = normalizeSeedText(label);
        const type = normalizeExamType(labelText);
        const year = normalizeAcademicYear(labelText);

        if (candidate.hostname !== courseUrl.hostname) return false;
        if (!year || type === 'diger') return false;
        if (candidate.pathname.includes('/wp-')) return false;
        if (candidate.pathname === courseUrl.pathname) return false;
        return true;
    } catch {
        return false;
    }
}

function buildExamRecord(href, label) {
    const type = normalizeExamType(label);
    let year = normalizeAcademicYear(label);
    if (!year) {
        const datedPathMatch = String(href || '').match(/\/(20\d{2})\/\d{2}\/\d{2}\//);
        if (datedPathMatch) {
            const singleYear = Number(datedPathMatch[1]);
            year = {
                exam_year_label: String(singleYear),
                exam_year_start: singleYear,
                exam_year_end: singleYear
            };
        }
    }
    if (!year) year = normalizeAcademicYear(href);
    if (!year || type === 'diger') return null;

    return ExamSchema.parse({
        exam_name: cleanInlineQuestionText(label),
        exam_url: require('./live-discovery').sourceUrl(href) || href,
        exam_year_label: year.exam_year_label,
        exam_type: type,
        title: buildExamTitle(label, year.exam_year_label)
    });
}

function buildUnitQuizRecord(course, href, label) {
    let year = normalizeAcademicYear(label);
    if (!year) {
        const datedPathMatch = String(href || '').match(/\/(20\d{2})\/\d{2}\/\d{2}\//);
        if (datedPathMatch) {
            const singleYear = Number(datedPathMatch[1]);
            year = {
                exam_year_label: String(singleYear),
                exam_year_start: singleYear,
                exam_year_end: singleYear
            };
        }
    }

    return ExamSchema.parse({
        exam_name: cleanInlineQuestionText(label),
        exam_url: require('./live-discovery').sourceUrl(href) || href,
        exam_year_label: year?.exam_year_label || course.year_label,
        exam_type: 'diger',
        title: cleanInlineQuestionText(label)
    });
}

function isLikelyUnitQuizUrl(course, href, label) {
    try {
        const candidate = new URL(href);
        const courseUrl = new URL(course.course_url);
        const labelText = toAsciiSearchText(label);
        const pathname = candidate.pathname.toLowerCase();
        const courseSlug = String(course.course_slug || '').toLowerCase();

        if (candidate.hostname !== courseUrl.hostname) return false;
        if (candidate.pathname === courseUrl.pathname) return false;
        if (candidate.pathname.includes('/wp-')) return false;
        if (!/^\/20\d{2}\/\d{2}\/\d{2}\//.test(candidate.pathname) && !/\/(?:wp_quiz|quiz|sinav)\//.test(candidate.pathname) && !/(?:quiz|test|unite|deneme)/.test(candidate.pathname)) return false;

        const isUnitLabel = /(^| )(?:unite|unit|quiz|test|deneme)( |$)|^\d+\s*[-.)]\s*/.test(labelText);
        if (!isUnitLabel) return false;

        const slugTokens = courseSlug.split('-').filter((token) => token.length >= 4);
        const matchedTokens = slugTokens.filter((token) => pathname.includes(token));
        return matchedTokens.length >= Math.min(2, slugTokens.length) && matchedTokens.length > 0;
    } catch {
        return false;
    }
}

function extractCourseSearchLabels($, root) {
    const labels = [];
    const seen = new Set();

    root.find('table').each((_, tableNode) => {
        const table = $(tableNode);
        const rows = table.find('tr');
        if (!rows.length) return;

        const headerRow = rows.first();
        const headers = headerRow.find('th').map((__, cell) => cleanInlineQuestionText(normalizeSeedText($(cell).text()))).get();
        if (headers.length >= 2) {
            rows.slice(1).each((__, rowNode) => {
                const cells = $(rowNode).find('td').map((___, cell) => cleanInlineQuestionText(normalizeSeedText($(cell).text()))).get();
                cells.forEach((cellText, index) => {
                    if (!cellText) return;
                    const headerText = headers[index] || '';
                    const combined = cleanInlineQuestionText(`${headerText} ${cellText}`.trim());
                    const isUnitLike = /(?:^| )unite\b|(?:^| )unit\b|-\d+$|\d+$/.test(toAsciiSearchText(cellText));
                    if (normalizeExamType(combined) === 'diger' && !isUnitLike) return;
                    if (seen.has(combined)) return;
                    seen.add(combined);
                    labels.push(combined);
                });
            });
            return;
        }

        rows.each((__, rowNode) => {
            $(rowNode).find('td, th').each((___, cell) => {
                const text = cleanInlineQuestionText(normalizeSeedText($(cell).text()));
                if (!text) return;
                const isUnitLike = /(?:^| )unite\b|(?:^| )unit\b|-\d+$|\d+$/.test(toAsciiSearchText(text));
                if (normalizeExamType(text) === 'diger' && !isUnitLike) return;
                if (seen.has(text)) return;
                seen.add(text);
                labels.push(text);
            });
        });
    });

    return labels;
}

function scoreCourseSearchCandidate(course, label, candidate) {
    const haystack = toAsciiSearchText(`${candidate.title} ${candidate.url || ''}`);
    const courseTokens = toAsciiSearchText(course.course_name || '').split(' ').filter((token) => token.length >= 4);
    const labelTokens = toAsciiSearchText(label || '').split(' ').filter((token) => token.length >= 3 && !['vize', 'final', 'butunleme', 'unite', 'unit'].includes(token));
    const matchedCourseTokens = courseTokens.filter((token) => haystack.includes(token));
    const matchedLabelTokens = labelTokens.filter((token) => haystack.includes(token));
    return (matchedCourseTokens.length * 3) + matchedLabelTokens.length;
}

function isUsableUnitSearchCandidate(course, candidate) {
    try {
        const candidateUrl = new URL(candidate?.url || '');
        const courseUrl = new URL(course?.course_url || '');
        if (candidateUrl.pathname === courseUrl.pathname) return false;

        const haystack = toAsciiSearchText(`${candidate.title || ''} ${candidate.url || ''}`);
        return /(unite|unit|vize|final|butunleme)/.test(haystack) || /\/20\d{2}\//.test(candidateUrl.pathname);
    } catch {
        return false;
    }
}

async function resolveCourseExamFallbacks(course, labels, http) {
    const results = [];
    const seen = new Set();

    for (const label of labels.slice(0, 16)) {
        const query = cleanInlineQuestionText(`${course.course_name} ${label}`.trim());
        if (!query) continue;

        let searchHtml;
        try {
            searchHtml = await http.fetchHtml(`https://lolonolo.com/?s=${encodeURIComponent(toAsciiSearchText(query))}`);
        } catch {
            continue;
        }

        const $ = cheerio.load(searchHtml);
        const candidates = [];
        $('article').each((_, node) => {
            const link = $(node).find('h2 a, h3 a, .cm-entry-title a').first();
            if (!link.length) return;
            const href = String(link.attr('href') || '').trim();
            const title = cleanInlineQuestionText(normalizeSeedText(link.text()));
            if (!href || !title || href.includes('/wp_quiz/')) return;
            candidates.push({ url: href, title, score: scoreCourseSearchCandidate(course, label, { url: href, title }) });
        });

        const candidate = candidates.sort((left, right) => right.score - left.score)[0];
        if (!candidate || candidate.score < 3) continue;

        const isUnitLike = /(?:^| )unite\b|(?:^| )unit\b|-\d+$|\d+$/.test(toAsciiSearchText(label));
        if (isUnitLike && !isUsableUnitSearchCandidate(course, candidate)) continue;
        const record = isUnitLike
            ? buildUnitQuizRecord(course, candidate.url, `${course.course_name} ${label}`)
            : buildExamRecord(candidate.url, candidate.title) || buildExamRecord(candidate.url, label);
        if (!record) continue;

        const key = `${record.exam_url}::${record.title}`;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push(record);
    }

    return results;
}

function parseCoursePage(html, course) {
    const $ = cheerio.load(html);
    const root = extractContentRoot($);
    const exams = [];
    const fallbackExams = [];
    const unitQuizzes = [];
    const seen = new Set();
    const fallbackSeen = new Set();
    const unitSeen = new Set();

    root.find('a').each((_, anchor) => {
        const href = $(anchor).attr('href');
        const label = textOf($(anchor));
        if (!href || !label || !/^https?:\/\//i.test(href)) return;
        const strictMatch = isLikelyExamUrlForCourse(course, href, label);
        const relaxedMatch = isLikelyExamCandidate(course, href, label);
        if (!strictMatch && !relaxedMatch) return;

        const record = buildExamRecord(href, label);
        if (!record) return;

        const key = `${record.exam_url}::${record.title}`;
        if (strictMatch) {
            if (seen.has(key)) return;
            seen.add(key);
            exams.push(record);
            return;
        }

        if (fallbackSeen.has(key) || seen.has(key)) return;
        fallbackSeen.add(key);
        fallbackExams.push(record);
    });

    if (fallbackExams.length > 0) {
        exams.push(...fallbackExams);
    }

    {
        root.find('a').each((_, anchor) => {
            const href = $(anchor).attr('href');
            const label = textOf($(anchor));
            if (!href || !label || !/^https?:\/\//i.test(href)) return;
            if (!isLikelyUnitQuizUrl(course, href, label)) return;

            const record = buildUnitQuizRecord(course, href, `${course.course_name} ${label} Quiz`);
            const key = record.exam_url;
            if (unitSeen.has(key) || seen.has(key)) return;
            unitSeen.add(key);
            unitQuizzes.push(record);
        });
    }

    if (unitQuizzes.length > 0) {
        exams.push(...unitQuizzes);
    }

    if (exams.length === 0) {
        const inlineDomResult = parseExamPageDom(html);
        const inlineExamResult = inlineDomResult.questions.length > 0 ? inlineDomResult : parseExamPageStructured(html);
        if (inlineExamResult.questions.length > 0) {
            exams.push(ExamSchema.parse({
                exam_name: `${course.course_name} Quiz`,
                exam_url: course.course_url,
                exam_year_label: course.year_label,
                exam_type: 'diger',
                title: `${course.course_name} Quiz`
            }));
        }
    }

    return {
        page_title: textOf($('h1').first()),
        exams,
        diagnostics: {
            strict_exam_matches: exams.length > 0 ? exams.length : 0,
            relaxed_exam_matches: fallbackExams.length
        }
    };
}

function parseExamPage(html) {
    const pageRoot = extractContentRoot(cheerio.load(html));
    const text = extractReadableText(pageRoot).replace(/\r/g, '').replace(/\u00a0/g, ' ');
    const startMatch = text.match(/(?:^|\n|\s)\s*1[\.\-]\s/u);
    const trimmedText = startMatch ? text.slice(startMatch.index).trim() : text.trim();
    const blocks = [...trimmedText.matchAll(/(?:^|\n|\s)(\d+)[\.\-]\s*([\s\S]*?)(?=(?:\s+\d+[\.\-]\s)|$)/gu)];
    const questions = [];

    for (const block of blocks) {
        const questionNo = Number(block[1]);
        const body = String(block[2] || '').trim();
        if (!questionNo || !body) continue;
        const answerMatch = body.match(/(?:Doğru Cevap|Dogru Cevap|Cevap)\s*[:：-]?\s*([A-E])(?:[).:-])?\s*(.+?)?\s*$/iu);
        if (!answerMatch) continue;

        const correctOption = String(answerMatch[1]).toUpperCase();
        const withoutAnswer = body.slice(0, answerMatch.index).trim();
        const optionMatches = [...withoutAnswer.matchAll(/(?:^|\s)([A-E])[).:-]\s*(.+?)(?=(?:\s+[A-E][).:-]\s*)|$)/gsu)];
        if (optionMatches.length !== 5) continue;

        const questionText = withoutAnswer.slice(0, optionMatches[0].index).replace(/\s+/g, ' ').trim();
        if (!questionText) continue;

        const optionMap = {};
        for (const optionMatch of optionMatches) {
            optionMap[optionMatch[1].toUpperCase()] = normalizeQuestionLikeText(optionMatch[2]);
        }

        if (!optionMap.A || !optionMap.B || !optionMap.C || !optionMap.D || !optionMap.E) continue;

        const payload = QuestionSchema.parse({
            question_no: questionNo,
            question_text: normalizeQuestionLikeText(questionText),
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
        const headingText = normalizeQuestionLikeText(extractReadableText($question.find('.hdq_question_heading').first())).trim();
        if (!headingText) return;

        const headingMatch = headingText.match(/^(?:Soru\s*)?#?\s*(\d+)[.)-]\s*(.+)$/iu);
        const questionNo = headingMatch ? Number(headingMatch[1]) : questions.length + 1;
        const questionText = normalizeQuestionLikeText(headingMatch ? headingMatch[2] : headingText);
        if (!questionNo || !questionText) return;

        const optionMap = {};
        let correctOption = null;

        $question.find('.hdq_label_answer').each((__, labelNode) => {
            const $label = $(labelNode);
            const input = $label.find('input').first();
            const inputTitle = normalizeQuestionLikeText(input.attr('title') || '');
            const ariaText = normalizeQuestionLikeText(extractReadableText($label.find('.hdq_aria_label').first()) || '');
            const spanText = normalizeQuestionLikeText(extractReadableText($label.find('span').last()) || '');
            const rawText = inputTitle || ariaText || spanText;
            const optionMatch = rawText.match(/^([A-Ea-e])[).:-]\s*(.+)$/u);
            if (!optionMatch) return;

            const letter = String(optionMatch[1]).toUpperCase();
            const optionText = normalizeQuestionLikeText(optionMatch[2]);
            if (!optionText) return;

            optionMap[letter] = optionText;
            if (String(input.attr('value') || '').trim() === '1') {
                correctOption = letter;
            }
        });

        if (!correctOption) {
            const answerText = normalizeQuestionLikeText(extractReadableText($question.find('.hdq_question_after_text'))).trim();
            const answerMatch = answerText.match(/(?:Dogru Cevap|Doğru Cevap|Cevap)\s*[:：-]?\s*([A-E])[).:-]?\s*(.+)?$/iu);
            if (answerMatch) {
                correctOption = String(answerMatch[1]).toUpperCase();
            }
        }

        const payload = buildQuestionPayload(questionNo, questionText, optionMap, correctOption);
        if (!payload) return;
        questions.push(payload);
    });

    return { questions };
}

function parseExamPageStructured(html) {
    const $ = cheerio.load(html);
    $('style, script, noscript').remove();

    const text = extractReadableText(extractContentRoot($))
        .replace(/\r/g, '')
        .replace(/\u00a0/g, ' ')
        .replace(/([?!.:])([A-Ea-e])[).:-]/g, '$1 $2) ');
    const startMatch = text.match(/(?:^|\n|\s)\s*1[\.\-\)]\s/u);
    const trimmedText = startMatch ? text.slice(startMatch.index).trim() : text.trim();
    const blocks = [...trimmedText.matchAll(/(?:^|\n|\s)(\d+)[\.\-\)]\s*([\s\S]*?)(?=(?:\s+\d+[\.\-\)]\s)|$)/gu)];
    const questions = [];

    for (const block of blocks) {
        const questionNo = Number(block[1]);
        const body = String(block[2] || '').trim();
        if (!questionNo || !body) continue;

        const answerMatch = body.match(/(?:Doğru Cevap|Dogru Cevap|Cevap)\s*[:：-]?\s*([A-Ea-e])(?:[).:-])?\s*(.+?)?/iu);
        if (!answerMatch) continue;

        const correctOption = String(answerMatch[1]).toUpperCase();
        const withoutAnswer = body.slice(0, answerMatch.index).trim();
        const optionMatches = [...withoutAnswer.matchAll(/(?:^|\s)([A-Ea-e])[).:-]\s*(.+?)(?=(?:\s+[A-Ea-e][).:-]\s*)|$)/gsu)];
        const finalOptionMatches = optionMatches.length >= 5 ? optionMatches.slice(-5) : optionMatches;
        if (finalOptionMatches.length !== 5) continue;

        const questionText = withoutAnswer.slice(0, finalOptionMatches[0].index).replace(/\s+/g, ' ').trim();
        if (!questionText) continue;

        const optionMap = {};
        for (const optionMatch of finalOptionMatches) {
            optionMap[optionMatch[1].toUpperCase()] = normalizeQuestionLikeText(optionMatch[2]);
        }

        if (!optionMap.A || !optionMap.B || !optionMap.C || !optionMap.D || !optionMap.E) continue;

        const payload = QuestionSchema.parse({
            question_no: questionNo,
            question_text: normalizeQuestionLikeText(questionText),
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

function parseExamPageStructuredEnhanced(html) {
    const $ = cheerio.load(html);
    $('style, script, noscript').remove();

    const text = extractReadableText(extractContentRoot($))
        .replace(/\r/g, '')
        .replace(/\u00a0/g, ' ')
        .replace(/([?!.:])([A-Ea-e])[).:-]/g, '$1 $2) ');
    const startMatch = text.match(/(?:^|\n|\s)\s*1[\.\-\)]\s/u);
    const trimmedText = startMatch ? text.slice(startMatch.index).trim() : text.trim();
    const blocks = [...trimmedText.matchAll(/(?:^|\n|\s)(\d+)[\.\-\)]\s*([\s\S]*?)(?=(?:\s+\d+[\.\-\)]\s)|$)/gu)];
    const questions = [];

    for (const block of blocks) {
        const questionNo = Number(block[1]);
        const body = String(block[2] || '').trim();
        if (!questionNo || !body) continue;

        const answerMatch = body.match(/(?:Doğru Cevap|Dogru Cevap|Cevap)\s*[:：-]?\s*([\s\S]+)$/iu);
        if (!answerMatch) continue;

        const withoutAnswer = body.slice(0, answerMatch.index).trim();
        const optionResult = extractStructuredOptionMap(withoutAnswer);
        if (!optionResult) continue;

        const questionText = withoutAnswer.slice(0, optionResult.firstOptionIndex).replace(/\s+/g, ' ').trim();
        const correctOption = inferCorrectOption(optionResult.optionMap, answerMatch[1]);
        const payload = buildQuestionPayload(questionNo, questionText, optionResult.optionMap, correctOption);
        if (payload) {
            questions.push(payload);
        }
    }

    return { questions };
}

async function crawlDepartment(seed, options = {}) {
    const http = options.http || createScraperHttpClient(options);
    const normalizedSeed = {
        ...seed,
        department_url: normalizeDepartmentUrl(seed.department_url)
    };
    const html = await http.fetchHtml(normalizedSeed.department_url);
    return parseDepartmentPage(html, normalizedSeed);
}

async function crawlCourse(course, options = {}) {
    const http = options.http || createScraperHttpClient(options);
    const html = await http.fetchHtml(course.course_url);
    const parsed = parseCoursePage(html, course);
    if (parsed.exams.length > 0) {
        return parsed;
    }

    const $ = cheerio.load(html);
    const root = extractContentRoot($);
    const labels = extractCourseSearchLabels($, root);
    if (labels.length === 0) {
        return parsed;
    }

    const fallbackExams = await resolveCourseExamFallbacks(course, labels, http);
    if (fallbackExams.length === 0) {
        return parsed;
    }

    return {
        ...parsed,
        exams: fallbackExams,
        diagnostics: {
            ...(parsed.diagnostics || {}),
            search_label_matches: labels.length,
            search_exam_matches: fallbackExams.length
        }
    };
}

async function crawlExam(exam, options = {}) {
    const http = options.http || createScraperHttpClient(options);
    const response = await http.fetch(exam.exam_url);
    let html = response.data;
    let finalUrl = getResponseFinalUrl(response, exam.exam_url);
    const domResult = parseExamPageDom(html, exam);
    if (domResult.questions.length > 0) {
        return {
            ...domResult,
            parser: 'dom',
            finalUrl
        };
    }

    const textResult = parseExamPageStructuredEnhanced(html, exam);
    if (textResult.questions.length > 0) {
        return {
            ...textResult,
            parser: 'text',
            finalUrl
        };
    }

    const tableResult = parseTableQuestionRows(html);
    if (tableResult.questions.length > 0) {
        return {
            ...tableResult,
            parser: 'table',
            finalUrl
        };
    }

    let canUseSearchFallback = String(exam.exam_url || '').includes('/wp_quiz/');
    if (!canUseSearchFallback) {
        try {
            canUseSearchFallback = new URL(finalUrl).pathname === '/';
        } catch {
            canUseSearchFallback = false;
        }
    }

    const fallback = canUseSearchFallback ? await resolveWordpressExamHtml(exam, http) : null;
    if (fallback) {
        html = fallback.html;
        finalUrl = fallback.sourceUrl;

        const fallbackDomResult = parseExamPageDom(html, exam);
        if (fallbackDomResult.questions.length > 0) {
            return {
                ...fallbackDomResult,
                parser: 'wp-json-dom',
                finalUrl
            };
        }

        const fallbackTextResult = parseExamPageStructuredEnhanced(html, exam);
        if (fallbackTextResult.questions.length > 0) {
            return {
                ...fallbackTextResult,
                parser: 'wp-json-text',
                finalUrl
            };
        }

        const fallbackTableResult = parseTableQuestionRows(html);
        if (fallbackTableResult.questions.length > 0) {
            return {
                ...fallbackTableResult,
                parser: 'wp-json-table',
                finalUrl
            };
        }
    }

    return {
        questions: [],
        parser: isAnswerOnlyPage(html) ? 'answer_only' : 'empty',
        finalUrl
    };
}

module.exports = {
    inferCorrectOption,
    parseExamPageDom,
    parseExamPageStructuredEnhanced,
    parseTableQuestionRows,
    buildExamRecord,
    buildUnitQuizRecord,
    loadCanonicalSeeds,
    parseDepartmentPage,
    parseCoursePage,
    parseExamPage,
    crawlDepartment,
    crawlCourse,
    crawlExam,
    hashText
};
