const fs = require('fs');
const path = require('path');
const cheerio = require('cheerio');
const { Client } = require('pg');
const { createScraperHttpClient } = require('../scraper/http-client');
const { normalizeSeedText } = require('../scraper/seed-canonicalizer');
const { toAsciiSearchText, normalizeExamType } = require('../scraper/normalize');

function loadEnvFile(filePath) {
    return Object.fromEntries(
        fs.readFileSync(filePath, 'utf8')
            .split(/\r?\n/)
            .filter(Boolean)
            .filter((line) => !line.startsWith('#'))
            .map((line) => {
                const index = line.indexOf('=');
                return [line.slice(0, index), line.slice(index + 1)];
            })
    );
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

function compactText(value) {
    return normalizeSeedText(value || '').replace(/\s+/g, ' ').trim();
}

function classifyExamPage(html, finalUrl) {
    const $ = cheerio.load(html);
    const root = extractContentRoot($);
    const text = compactText(root.text());
    const ascii = toAsciiSearchText(text);
    const finalPath = (() => {
        try {
            return new URL(finalUrl).pathname;
        } catch {
            return '';
        }
    })();

    const optionMarkers = (text.match(/\b[A-Ea-e]\s*[-.)]/g) || []).length;
    const answerMarkers = (text.match(/(?:Doğru Cevap|Dogru Cevap|Cevap)\s*[:：-]/gi) || []).length;
    const questionMarkers = (text.match(/(?:^|\s)(?:#?\d+)\s*[-.)]/g) || []).length;
    const hasQuizDom = $('.hdq_question').length > 0;

    if (finalPath === '/' || ascii.includes('ana sayfa') && ascii.includes('okulunu sec')) {
        return 'redirect_or_dead_link';
    }
    if (hasQuizDom) {
        return 'quiz_dom_but_unparsed';
    }
    if (answerMarkers > 0 && optionMarkers === 0) {
        return 'answer_only_page';
    }
    if (answerMarkers > 0 && optionMarkers > 0 && !/\bE\s*[-.)]/.test(text) && /\bD\s*[-.)]/.test(text)) {
        return 'four_option_page';
    }
    if (answerMarkers > 0 && optionMarkers > 0) {
        return 'structured_but_unparsed';
    }
    if (questionMarkers > 0 && answerMarkers === 0 && optionMarkers > 0) {
        return 'options_without_answer_key';
    }
    return 'unknown_exam_shape';
}

function collectCourseLabels($) {
    const root = extractContentRoot($);
    const labels = [];
    root.find('table td, table th').each((_, node) => {
        const text = compactText($(node).text());
        if (!text) return;
        if (normalizeExamType(text) === 'diger' && !/(?:^| )unite\b|(?:^| )unit\b|-\d+$|\d+$/.test(toAsciiSearchText(text))) return;
        labels.push(text);
    });
    return [...new Set(labels)];
}

function classifyCoursePage(html, finalUrl) {
    const $ = cheerio.load(html);
    const root = extractContentRoot($);
    const anchors = root.find('a').length;
    const text = compactText(root.text());
    const ascii = toAsciiSearchText(text);
    const labels = collectCourseLabels($);
    const examishLabels = labels.filter((label) => normalizeExamType(label) !== 'diger');
    const unitLabels = labels.filter((label) => /(?:^| )unite\b|(?:^| )unit\b|-\d+$|\d+$/.test(toAsciiSearchText(label)));
    const finalPath = (() => {
        try {
            return new URL(finalUrl).pathname;
        } catch {
            return '';
        }
    })();

    if (finalPath === '/' || ascii.includes('ana sayfa') && ascii.includes('okulunu sec')) {
        return 'redirect_or_dead_course';
    }
    if (anchors === 0 && (examishLabels.length > 0 || unitLabels.length > 0)) {
        return 'table_labels_without_links';
    }
    if (anchors > 0 && examishLabels.length === 0 && unitLabels.length > 0) {
        return 'unit_labels_without_exam_links';
    }
    if (anchors > 0 && examishLabels.length === 0) {
        return 'no_exam_signals';
    }
    return 'unknown_course_shape';
}

async function classifyIssue(http, issue) {
    let response;
    try {
        response = await http.fetch(issue.source_url, { maxRedirects: 5 });
    } catch (error) {
        return {
            issue_code: issue.issue_code,
            source_url: issue.source_url,
            classification: 'fetch_error',
            detail: error.message
        };
    }

    const html = String(response.data || '');
    const finalUrl = String(response?.request?.res?.responseUrl || response?.config?.url || issue.source_url);

    const classification = issue.issue_code === 'COURSE_WITHOUT_EXAMS'
        ? classifyCoursePage(html, finalUrl)
        : classifyExamPage(html, finalUrl);

    return {
        issue_code: issue.issue_code,
        source_url: issue.source_url,
        classification,
        final_url: finalUrl
    };
}

async function main() {
    const env = loadEnvFile(path.join(__dirname, '..', '.env.production'));
    const client = new Client({ connectionString: env.DATABASE_URL });
    const http = createScraperHttpClient({ retries: 1, retryDelayMs: 800, minDelayMs: 300 });
    await client.connect();

    try {
        const issues = await client.query(`
            SELECT issue_code, source_url
            FROM scrape_issues
            WHERE source_url IS NOT NULL
            ORDER BY issue_code, source_url
        `);

        const unique = [];
        const seen = new Set();
        for (const row of issues.rows) {
            const key = `${row.issue_code}::${row.source_url}`;
            if (seen.has(key)) continue;
            seen.add(key);
            unique.push(row);
        }

        const results = [];
        for (const issue of unique) {
            results.push(await classifyIssue(http, issue));
        }

        const summary = results.reduce((acc, item) => {
            const key = `${item.issue_code}:${item.classification}`;
            acc[key] = (acc[key] || 0) + 1;
            return acc;
        }, {});

        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const reportDir = path.join(__dirname, '..', 'reports');
        fs.mkdirSync(reportDir, { recursive: true });
        const jsonPath = path.join(reportDir, `scrape-issue-classification-${timestamp}.json`);
        const csvPath = path.join(reportDir, `scrape-issue-classification-${timestamp}.csv`);

        fs.writeFileSync(jsonPath, JSON.stringify({ generated_at: new Date().toISOString(), summary, results }, null, 2));
        fs.writeFileSync(
            csvPath,
            [
                'issue_code,classification,source_url,final_url',
                ...results.map((item) => [item.issue_code, item.classification, item.source_url, item.final_url || '']
                    .map((value) => `"${String(value || '').replace(/"/g, '""')}"`).join(','))
            ].join('\n')
        );

        console.log(JSON.stringify({ summary, jsonPath, csvPath }, null, 2));
    } finally {
        await client.end();
    }
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
