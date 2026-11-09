const cheerio = require('cheerio');
const { UNIVERSITY_SEED_CONFIG } = require('./constants');
const { slugify, toAsciiSearchText, normalizeSemesterLabel, buildYearLabel } = require('./normalize');

const SOURCE_ORIGIN = 'https://lolonolo.com';

function sourceUrl(value, base = SOURCE_ORIGIN) {
    try {
        const url = new URL(value, base);
        if (!['http:', 'https:'].includes(url.protocol) || !['lolonolo.com', 'www.lolonolo.com'].includes(url.hostname) || url.username || url.password) return null;
        if (/\/(?:wp-admin|wp-includes|wp-content|feed|tag)\//i.test(url.pathname)) return null;
        url.protocol = 'https:';
        url.hostname = 'lolonolo.com';
        url.hash = '';
        for (const key of [...url.searchParams.keys()]) if (!['p', 'page', 'paged', 's'].includes(key)) url.searchParams.delete(key);
        if (!url.search && !/\.[a-z0-9]+$/i.test(url.pathname) && !url.pathname.endsWith('/')) url.pathname += '/';
        return url.href;
    } catch { return null; }
}

function contentRoot($) {
    for (const selector of ['#cm-primary article .cm-entry-summary', '#cm-primary article .cm-entry-content', '#cm-primary article .entry-content', '#cm-primary article', '.entry-content', 'main', 'body']) {
        if ($(selector).length) return $(selector).first();
    }
    return $.root();
}

function discoverUniversities(html) {
    const universities = new Map(UNIVERSITY_SEED_CONFIG.map(({key,name,baseUrl}) => [baseUrl, {key,name,baseUrl}]));
    if (html) {
        const $ = cheerio.load(html);
        $('main a[href], nav a[href], .entry-content a[href]').each((_, link) => {
            const baseUrl = sourceUrl($(link).attr('href'));
            const name = $(link).text().replace(/\s+/g, ' ').trim();
            if (!baseUrl || universities.has(baseUrl) || !/universitesi.*(?:aof|auzef|auzem|acikogretim|acik ve uzaktan egitim)/.test(toAsciiSearchText(name))) return;
            const url = new URL(baseUrl);
            if (url.search || !/^\/[a-z0-9-]+\/$/.test(url.pathname)) return;
            universities.set(baseUrl, {key:slugify(url.pathname).replace(/-/g,'_').toUpperCase(),name,baseUrl});
        });
    }
    return [...universities.values()];
}

function discoverDepartments(html, university) {
    if (university.embedded_seeds) return university.embedded_seeds.map(seed => ({
        ...seed, university_key: university.key, university_name: university.name,
        department_slug: slugify(seed.department_name), source_base_url: university.baseUrl,
        source_pdf: 'live-directory', reassign_university: true
    }));
    const $ = cheerio.load(html);
    const root = contentRoot($);
    const prefix = new URL(university.baseUrl).pathname;
    const seeds = new Map();
    root.find('a[href]').each((_, a) => {
        const url = sourceUrl($(a).attr('href'), university.baseUrl);
        const name = $(a).text().replace(/\s+/g, ' ').trim();
        if (!url || !name || !new URL(url).pathname.startsWith(prefix) || url === sourceUrl(university.baseUrl)) return;
        if (new URL(url).pathname.split('/').filter(Boolean).length !== 2) return;
        const table = $(a).closest('table');
        const tableText = toAsciiSearchText(table.text());
        // University directories may also contain common-course tables. Those are not departments.
        const courseTable = /ortak ders|tum ders|[0-9]+\.\s*(?:sinif|yil)|guz donemi|bahar donemi/.test(tableText);
        const codeLabel = /^[A-ZÇĞİÖŞÜ]{2,}\s*\d{3,}/u.test(name);
        const commonCourse = /^(?:ataturk ilkeleri|turk dili|yabanci dil|ingilizce|temel sigortacilik)/.test(toAsciiSearchText(name).replace(/^ata aof\s*[-–]?\s*/, ''));
        if (courseTable || codeLabel || commonCourse) return;
        seeds.set(url, {
            university_key: university.key, university_name: university.name,
            department_name: name, department_slug: slugify(name), department_url: url,
            source_base_url: university.baseUrl, source_pdf: 'live-directory'
        });
    });
    return [...seeds.values()];
}

function discoverCourses(html, seed) {
    const $ = cheerio.load(html);
    const root = contentRoot($);
    const found = new Map();
    root.find('table').each((_, table) => {
        const termHeading = value => /^(?:[1-8]\.\s*(?:sinif|yil)\s*)?(?:guz|bahar|yaz)(?:\s|$)/.test(toAsciiSearchText(value));
        const ownRows = $(table).find('tr').filter((__, row) => $(row).closest('table')[0] === table);
        const precedingRows = $(table).closest('td,th').closest('tr').prevAll('tr').toArray();
        const inheritedHeading = precedingRows.map(row => $(row).text().replace(/\s+/g,' ').trim()).find(label => label.length < 90 && termHeading(label));
        if (!inheritedHeading && !ownRows.toArray().some(row => !$(row).find('a,table').length && termHeading($(row).text().trim()) && $(row).text().trim().length < 90)) return;
        const parentText = $(table).parents('table').first().text();
        const initialYear = `${$(table).text()} ${parentText}`.match(/(?:^|\s)([1-8])\.\s*(?:Sınıf|Sinif|Yıl|Yil)/i);
        let year = initialYear ? Number(initialYear[1]) : 1;
        let semester = inheritedHeading ? normalizeSemesterLabel(inheritedHeading) : null;
        $(table).find('tr').each((__, tr) => {
            if ($(tr).closest('table')[0] !== table) return;
            const row = $(tr);
            const label = row.text().replace(/\s+/g, ' ').trim();
            const yearMatch = toAsciiSearchText(label).match(/(?:^|\s)([1-8])\.\s*(?:sinif|yil)/);
            if (yearMatch && !row.find('a,table').length) { year = Number(yearMatch[1]); semester = termHeading(label) ? normalizeSemesterLabel(label) : null; return; }
            const term = normalizeSemesterLabel(label);
            if (term && termHeading(label) && !row.find('a,table').length && label.length < 90) { semester = term; return; }
            if (!semester) return;
            if ($(table).find('table').length && !row.find('a').length) return;
            const cells = row.children('td, th');
            cells.each((___, cell) => {
                if ($(cell).find('table').length) return;
                const links = $(cell).find('a[href]');
                const candidates = links.length ? links.toArray() : [cell];
                for (const node of candidates) {
                    const name = $(node).text().replace(/\s+/g, ' ').trim();
                    if (!name || name.length < 3 || name.length > 200 || /^[A-ZÇĞİÖŞÜ]+\d+[A-Z]?$/iu.test(name) || /lolonolo|ogrenci dostu|donem|^toplam|^ders(?:in)? adi|^ders kodu/i.test(toAsciiSearchText(name))) continue;
                    const url = links.length ? sourceUrl($(node).attr('href'), seed.department_url) : null;
                    if (links.length && !url) continue;
                    if (url === sourceUrl(seed.department_url)) continue;
                    const course = {
                        course_name: name, course_slug: slugify(name), course_url: url,
                        year_number: year, semester, year_label: buildYearLabel(year, semester)
                    };
                    const key = `${toAsciiSearchText(name)}|${year}|${semester}`;
                    if (!found.has(key) || url) found.set(key, course);
                }
            });
        });
    });
    return [...found.values()];
}

function sitemapEntries(xml) {
    const $ = cheerio.load(xml, { xmlMode: true });
    const indexes = [];
    const pages = [];
    $('sitemap').each((_, node) => {
        const url = sourceUrl($(node).find('loc').first().text());
        if (url && !/(?:image|video|news)-sitemap/.test(url)) indexes.push(url);
    });
    $('url').each((_, node) => {
        const url = sourceUrl($(node).find('loc').first().text());
        const modified = $(node).find('lastmod').first().text();
        if (url) pages.push({ url, modified: modified && !Number.isNaN(Date.parse(modified)) ? new Date(modified).toISOString() : null });
    });
    return { indexes, pages };
}

function examStem(url) {
    const pathname = new URL(url).pathname;
    if (!/^\/20\d{2}\/\d{2}\/\d{2}\//.test(pathname) && !pathname.startsWith('/wp_quiz/')) return null;
    const slug = decodeURIComponent(pathname.split('/').filter(Boolean).pop());
    if (!/(?:20\d{2}|vize|final|butunleme|but|mezuniyet|uc-ders|tek-ders|yaz-okulu|deneme|quiz|unite)/i.test(slug)) return null;
    return normalizeCourseStem(slug.replace(/-(?:20\d{2}|vize|final|butunleme|but|mezuniyet|uc-ders|deneme|quiz|unite|tek-ders|yaz-okulu).*$/i, ''));
}

function normalizeCourseStem(value) {
    const roman = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8' };
    return String(value).replace(/-(i|ii|iii|iv|v|vi|vii|viii)$/i, (_, part) => `-${roman[part.toLowerCase()]}`);
}

module.exports = { SOURCE_ORIGIN, sourceUrl, contentRoot, discoverUniversities, discoverDepartments, discoverCourses, sitemapEntries, examStem, normalizeCourseStem };
