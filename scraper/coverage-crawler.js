const cheerio = require('cheerio');
const base = require('./lolonolo-crawler');
const { sourceUrl, contentRoot, examStem } = require('./live-discovery');
const { normalizeAcademicYear, normalizeExamType } = require('./normalize');

function sameExamIdentity(left, right) {
    if (!examStem(left) || examStem(left) !== examStem(right)) return false;
    const identity = url => {
        const slug = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop());
        const year = normalizeAcademicYear(slug);
        const unit = slug.match(/(?:unite|unit)-(\d+)/i)?.[1] || null;
        return JSON.stringify([year?.exam_year_start || null,year?.exam_year_end || null,normalizeExamType(slug.replace(/-/g,' ')),unit]);
    };
    return identity(left) === identity(right);
}

function parseExamDocument(html) {
    const $ = cheerio.load(html);
    const expected = contentRoot($).find('.hdq_question').length;
    const candidates = [
        ['dom', base.parseExamPageDom],
        ['text', base.parseExamPageStructuredEnhanced],
        ['table', base.parseTableQuestionRows],
        ['plain', base.parseExamPage]
    ].map(([parser, parse]) => {
        try {
            const parsed = parse(html);
            const numbered = new Map(parsed.questions.map(q => [q.question_no, q]));
            return { parser, questions: [...numbered.values()], duplicate_numbers: parsed.questions.length - numbered.size };
        } catch (error) { return { parser, questions: [], parser_error: error.message }; }
    });
    const best = expected > 0 ? candidates.find(c => c.parser === 'dom')
        : [...candidates].sort((a,b) => b.questions.length-a.questions.length)[0];
    const unsafeQuestions = [];
    contentRoot($).find('.hdq_question').each((i,node) => {
        const q = $(node);
        const inputs = q.find('.hdq_label_answer input').toArray();
        const answers = inputs.filter(n => $(n).attr('value') === '1');
        const labels = inputs.map(n => ($(n).attr('title') || '').match(/^([A-E])[).:-]/i)?.[1]?.toUpperCase());
        const after = q.find('.hdq_question_after_text').text().match(/(?:Doğru Cevap|Dogru Cevap|Cevap)\s*[:：-]\s*([A-E])(?:[).:\s-]|$)/iu);
        const marked = answers[0] && ($(answers[0]).attr('title') || '').match(/^([A-E])[).:-]/i)?.[1];
        if (after && marked && after[1].toUpperCase() !== marked.toUpperCase()) unsafeQuestions.push(i+1);
        if (answers.length !== 1 || new Set(labels.filter(Boolean)).size !== labels.length || q.find('img,svg,math,video,audio,iframe,canvas').length) unsafeQuestions.push(i+1);
    });
    const maxNumber = Math.max(0, ...best.questions.map(q => q.question_no || 0));
    const expectedCount = Math.max(expected,maxNumber);
    return {
        ...best, expected_count: expectedCount,
        complete: best.questions.length > 0 && best.questions.length >= expectedCount && !best.duplicate_numbers && !unsafeQuestions.length && (expected > 0 || !contentRoot($).find('img,svg,math,canvas').length),
        unsafe_questions: unsafeQuestions,
        diagnostics: candidates.map(c => ({ parser: c.parser, questions: c.questions.length, error: c.parser_error }))
    };
}

function pageLinks(html, currentUrl) {
    const $ = cheerio.load(html);
    const current = new URL(currentUrl);
    const basePath = current.pathname.replace(/\/(?:page\/)?\d+\/$/, '/');
    const links = new Set();
    $('.page-links a[href], a.post-page-numbers, .pagination a.next, .nav-links a.next, a.next.page-numbers').each((_, a) => {
        const url = sourceUrl($(a).attr('href'), currentUrl);
        if (!url || url === sourceUrl(currentUrl)) return;
        const path = new URL(url).pathname;
        // Do not accidentally follow "next article" or unrelated exam links.
        if (path.startsWith(basePath) && (/\/\d+\/$/.test(path) || new URL(url).searchParams.has('page') || new URL(url).searchParams.has('paged'))) links.add(url);
    });
    return [...links];
}

async function crawlCourseComplete(course, { http, sitemapExams = [] }) {
    const url = sourceUrl(course.course_url);
    const pending = [url];
    const seen = new Set();
    const documents = new Map();
    const exams = new Map();
    while (pending.length) {
        const page = pending.shift();
        if (!page || seen.has(page)) continue;
        if (seen.size >= 100) throw Object.assign(new Error('Ders sayfalama sınırına ulaşıldı; tarama tamamlanmadı.'), { code: 'PAGINATION_LIMIT' });
        seen.add(page);
        const html = await http.fetchHtml(page);
        documents.set(page, html);
        const $ = cheerio.load(html);
        // Resolve relative links before passing the existing exam parser.
        $('a[href]').each((_, a) => { const u = sourceUrl($(a).attr('href'), page); if (u) $(a).attr('href', u); });
        const parsed = base.parseCoursePage($.html(), course);
        for (const exam of parsed.exams) {
            const u = sourceUrl(exam.exam_url);
            if (u) exams.set(u, { ...exam, exam_url: u });
        }
        for (const next of pageLinks(html, page)) if (!seen.has(next)) pending.push(next);
    }
    for (const candidate of sitemapExams) {
        const label = decodeURIComponent(new URL(candidate.source_url).pathname.split('/').filter(Boolean).pop()).replace(/-/g, ' ');
        const record = base.buildExamRecord(candidate.source_url, label);
        if (record && !exams.has(record.exam_url)) exams.set(record.exam_url, record);
    }
    if (!exams.size) {
        // Some older course pages expose exam titles as text rather than links.
        const fallback = await base.crawlCourse(course, { http: {
            ...http,
            fetchHtml: async (page, config) => documents.get(sourceUrl(page)) || http.fetchHtml(page, config)
        } });
        for (const exam of fallback.exams) {
            const u = sourceUrl(exam.exam_url);
            if (u) exams.set(u, { ...exam, exam_url: u });
        }
    }
    return { exams: [...exams.values()], pages: seen.size };
}

async function crawlExamComplete(exam, { http }) {
    const documents = new Map();
    const wrapped = {
        ...http,
        async fetch(url, config) {
            const response = await http.fetch(url, config);
            if (typeof response.data === 'string' && !new URL(url).searchParams.has('s')) documents.set(sourceUrl(response.request?.res?.responseUrl || url), response.data);
            return response;
        },
        async fetchHtml(url, config) { return (await this.fetch(url, config)).data; }
    };
    const fallback = await base.crawlExam(exam, { http: wrapped });
    let best = null;
    for (const [url, html] of documents) {
        if (url !== sourceUrl(exam.exam_url) && !sameExamIdentity(exam.exam_url,url)) throw Object.assign(new Error('Kaynak farklı sınava yönlendirdi.'), {code:'SOURCE_REDIRECT_MISMATCH'});
        const parsed = parseExamDocument(html);
        if (!best || parsed.questions.length > best.questions.length) best = { ...parsed, finalUrl: url, html };
    }
    if (!best || !best.questions.length) {
        throw Object.assign(new Error(fallback.parser === 'answer_only' ? 'Kaynakta yalnızca cevap anahtarı var; tam soru metni yok.' : 'Kaynak sayfada doğrulanmış soru ayrıştırılamadı.'), { code: fallback.parser === 'answer_only' ? 'ANSWER_ONLY_SOURCE' : 'EXAM_WITHOUT_QUESTIONS', permanent: fallback.parser === 'answer_only' });
    }
    if (best.finalUrl !== sourceUrl(exam.exam_url)) {
        if (!sameExamIdentity(exam.exam_url,best.finalUrl)) throw Object.assign(new Error('Kaynak başka bir sınava yönlendirdi; yanlış sorular aktarılmadı.'), { code: 'SOURCE_REDIRECT_MISMATCH' });
    }
    const pages = new Set([best.finalUrl]);
    const pending = pageLinks(best.html, best.finalUrl);
    const questions = new Map(best.questions.map(q => [q.question_no, q]));
    let expected = best.expected_count;
    let complete = best.complete;
    while (pending.length) {
        const url = pending.shift();
        if (pages.has(url)) continue;
        if (pages.size >= 50) throw Object.assign(new Error('Sınav sayfalaması tamamlanamadı.'), { code: 'PAGINATION_LIMIT' });
        pages.add(url);
        const html = await http.fetchHtml(url);
        const parsed = parseExamDocument(html);
        complete &&= parsed.complete;
        for (const q of parsed.questions) {
            if (questions.has(q.question_no)) throw Object.assign(new Error('Sınav sayfalarında çakışan soru numaraları var.'), { code: 'DUPLICATE_QUESTION_NUMBER' });
            questions.set(q.question_no, q);
        }
        expected = Math.max(expected, ...parsed.questions.map(q => q.question_no || 0));
        pending.push(...pageLinks(html, url));
    }
    if (!complete || questions.size < expected) throw Object.assign(new Error(`Sınav doğrulanamadı: ${questions.size}/${expected} soru; eksik seçenek, belirsiz cevap veya aktarılamayan görsel olabilir. Mevcut kayıtlar korunuyor.`), { code: 'INCOMPLETE_EXAM' });
    return { questions: [...questions.values()].sort((a, b) => a.question_no - b.question_no), expected_count: expected, parser: best.parser, finalUrl: best.finalUrl, complete: true };
}

module.exports = { parseExamDocument, pageLinks, crawlCourseComplete, crawlExamComplete, sameExamIdentity };
