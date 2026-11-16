const cheerio = require('cheerio');
const base = require('./lolonolo-crawler');
const {parseSourceQuestions}=require('./source-questions');
const { sourceUrl, contentRoot, examStem } = require('./live-discovery');
const { toAsciiSearchText } = require('./normalize');
const {PARSER_VERSION}=require('./source-evidence');
const {courseTitleMatches,courseIdentity}=require('./course-resolver');

function sameExamIdentity(left,right) {
    const identity = value => {
        const url=sourceUrl(value);if(!url)return null;
        const parts=new URL(url).pathname.split('/').filter(Boolean);
        const roman={i:'1',ii:'2',iii:'3',iv:'4',v:'5',vi:'6',vii:'7',viii:'8'};
        return toAsciiSearchText(decodeURIComponent(parts.at(-1)||''))
            .replace(/-(i|ii|iii|iv|v|vi|vii|viii)(?=-(?:unite|20\d{2}|vize|final|butunleme|deneme|soru)|$)/gi,(_,n)=>'-'+roman[n.toLowerCase()])
            .replace(/-(?:sorulari|sorular|soru|online|cikmis|cevaplari)(?=-|$)/g,'').replace(/-+/g,'-').replace(/-$/,'');
    };
    const a=identity(left),b=identity(right);return !!a && a===b;
}

function parseExamDocument(html, sourceUrl) {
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
        if (after && marked && after[1].toUpperCase() !== marked.toUpperCase()) unsafeQuestions.push(Number(q.find('.hdq_question_heading').text().match(/^(?:Soru\s*)?#?\s*(\d+)/iu)?.[1]) || i+1);
        if (answers.length !== 1 || new Set(labels.filter(Boolean)).size !== labels.length || q.find('svg,math,video,audio,iframe,canvas').length) unsafeQuestions.push(i+1);
    });
    const maxNumber = Math.max(0, ...best.questions.map(q => q.question_no || 0));
    const expectedCount = Math.max(expected,maxNumber);
    return {
        ...best, questions: expected > 0 ? parseSourceQuestions(html, sourceUrl) : best.questions, expected_count: expectedCount,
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
        if(page===url && course.require_title_identity && !courseTitleMatches(course.course_name,$('h1').first().text())) throw Object.assign(new Error('Site haritasındaki aday dersin başlığı eşleşmedi; yanlış kaynak bağlanmadı.'),{code:'SOURCE_COURSE_IDENTITY_MISMATCH',permanent:true});
        // Resolve relative links before passing the existing exam parser.
        $('a[href]').each((_, a) => { const u = sourceUrl($(a).attr('href'), page); if (u) $(a).attr('href', u); });
        const parsed = base.parseCoursePage('<div class="entry-content">'+contentRoot($).html()+'</div>', course);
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
    if ([...documents.values()].some(html=>contentRoot(cheerio.load(html)).find('.hdq_question').length)) {
        const inline=base.buildUnitQuizRecord(course,url,course.course_name+' Kaynak Soruları');exams.set(url,inline);
    }
    if (!exams.size) {
        const identities=new Set([courseIdentity(course.course_name),courseIdentity(decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).at(-1)))]);
        const terms=[...new Set([course.course_name,courseIdentity(course.course_name).replace(/-/g,' ')])];
        for(const term of terms){
            const search=sourceUrl('/?s='+encodeURIComponent(term));
            const html=await http.fetchHtml(search);const $=cheerio.load(html);
            contentRoot($).find('a[href]').each((_,a)=>{
                const u=sourceUrl($(a).attr('href'),search);if(!u)return;
                const stem=examStem(u);if(!stem || !identities.has(courseIdentity(stem)))return;
                const label=$(a).text().trim();if(!label)return;
                const record=/unite-\d+/i.test(u) ? base.buildUnitQuizRecord(course,u,label) : base.buildExamRecord(u,label);
                if(record)exams.set(u,{...record,exam_url:u});
            });
            if(exams.size)break;
        }
    }
    return { exams: [...exams.values()], pages: seen.size,discovery_policy:'exact-search-v3' };
}

async function crawlExamComplete(exam, { http }) {
    const requested=sourceUrl(exam.exam_url);
    if(!requested)throw Object.assign(new Error('Geçersiz kaynak sınav adresi.'),{code:'SOURCE_OUT_OF_SCOPE',permanent:true});
    const response=await http.fetch(requested);
    const finalUrl=sourceUrl(response.request?.res?.responseUrl || requested);
    if(!finalUrl || (requested!==finalUrl && !sameExamIdentity(requested,finalUrl))) throw Object.assign(new Error('Kaynak farklı bir sınava yönlendirdi; sorular karıştırılmadı.'),{code:'SOURCE_REDIRECT_MISMATCH',permanent:true});
    const best={...parseExamDocument(response.data, finalUrl),html:response.data,finalUrl};
    const stamp=(parsed,html,url)=>parsed.questions.map(q=>({...q,source_content:{...q.source_content,source_page:url,document_hash:base.hashText(html),parser_version:PARSER_VERSION,fetched_at:new Date().toISOString()}}));
    best.questions=stamp(best,response.data,finalUrl);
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
        const pageResponse=await http.fetch(url);
        const pageFinal=sourceUrl(pageResponse.request?.res?.responseUrl || url);
        if(pageFinal!==sourceUrl(url))throw Object.assign(new Error('Sınav alt sayfası başka adrese yönlendirildi.'),{code:'SOURCE_REDIRECT_MISMATCH',permanent:true});
        const html=pageResponse.data;
        const parsed = parseExamDocument(html, pageFinal);
        parsed.questions=stamp(parsed,html,url);
        complete &&= parsed.complete;
        for (const q of parsed.questions) {
            if (questions.has(q.question_no)) {
                q.source_content.original_number ??= q.question_no;
                q.question_no=Math.max(0,...questions.keys())+1;
                q.source_content.quality_issues=[...(q.source_content.quality_issues||[]),'PAGINATION_NUMBER_REUSED'];
                complete=false;
            }
            questions.set(q.question_no, q);
        }
        expected = Math.max(expected, ...parsed.questions.map(q => q.question_no || 0));
        pending.push(...pageLinks(html, url));
    }
    const warnings = !complete || questions.size < expected || !questions.size
        ? [`Kaynak işlendi: ${questions.size}/${expected} soru aktarılabilir. Kaynakta bulunan soru içeriği aktarıldı; eksik seçenek ve belirsiz cevaplar kaynak haliyle korundu.`] : [];
    return { questions: [...questions.values()].sort((a,b)=>a.question_no-b.question_no), expected_count: expected, parser: best.parser, finalUrl: best.finalUrl, complete: !warnings.length, warnings };
}

module.exports = { parseExamDocument, pageLinks, crawlCourseComplete, crawlExamComplete, sameExamIdentity };
