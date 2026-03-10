const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { UNIVERSITY_SEED_CONFIG } = require('./constants');
const { DepartmentSeedSchema } = require('./schemas');

const PDF_MODULE_PATH = pathToFileURL(path.join(__dirname, '..', 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.mjs')).href;
const LETTER_PATTERN = '\\p{L}';

function normalizeWhitespace(value) {
    return String(value || '')
        .replace(/\u0000/g, ' ')
        .replace(/\u00a0/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function toAsciiText(value) {
    return mergeSplitTokens(normalizeWhitespace(value).normalize('NFKC'))
        .replace(/İ/g, 'I')
        .replace(/ı/g, 'i')
        .replace(/Ş/g, 'S')
        .replace(/ş/g, 's')
        .replace(/Ğ/g, 'G')
        .replace(/ğ/g, 'g')
        .replace(/Ü/g, 'U')
        .replace(/ü/g, 'u')
        .replace(/Ö/g, 'O')
        .replace(/ö/g, 'o')
        .replace(/Ç/g, 'C')
        .replace(/ç/g, 'c')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
}

function mergeSplitTokens(text) {
    let current = normalizeWhitespace(text).normalize('NFKC');

    for (let i = 0; i < 6; i += 1) {
        const next = current
            .replace(new RegExp(`\\b(${LETTER_PATTERN}{2,})\\s+(${LETTER_PATTERN})\\s+(${LETTER_PATTERN}{2,})\\b`, 'gu'), '$1$2$3')
            .replace(new RegExp(`\\b(${LETTER_PATTERN})\\s+(${LETTER_PATTERN})\\s+(${LETTER_PATTERN}{2,})\\b`, 'gu'), '$1$2$3')
            .replace(new RegExp(`\\b(${LETTER_PATTERN}{2,})\\s+(${LETTER_PATTERN})\\b`, 'gu'), '$1$2')
            .replace(new RegExp(`\\b(${LETTER_PATTERN})\\s+(${LETTER_PATTERN}{2,})\\b`, 'gu'), '$1$2');

        if (next === current) break;
        current = next;
    }

    return current;
}

function cleanName(text) {
    return mergeSplitTokens(text)
        .replace(/([a-zçğıöşü])([A-ZÇĞİÖŞÜ])/g, '$1 $2')
        .replace(/\s+-\s+/g, ' - ')
        .replace(/\(\s+/g, '(')
        .replace(/\s+\)/g, ')')
        .replace(/\s{2,}/g, ' ')
        .trim();
}

function cleanUrl(text) {
    let url = normalizeWhitespace(text).replace(/\s+/g, '');
    url = url.replace(/\u0000/g, '');
    if (url.endsWith('-')) return url;
    if (!url.endsWith('/')) url += '/';
    return url;
}

function shouldSkipLine(line) {
    const value = toAsciiText(line);
    const compact = value.replace(/\s+/g, '');
    if (!value) return true;

    return compact === 'auzefbolumurllistesi'
        || compact === 'anadoluaofbolumurllistesi'
        || compact.startsWith('ataturkaof') && compact.endsWith('bolumurllistesi')
        || compact === 'bolumadiurl'
        || compact === 'bolumveprogramlistesi'
        || compact === 'onlisansprogramlari'
        || compact === 'lisansprogramlari'
        || compact === 'dersadiurl'
        || compact.startsWith('buliste') && compact.includes('otomatikolarakolusturulmustur');
}

function shouldIgnoreRecord(name, url) {
    const loweredName = toAsciiText(name);
    const loweredUrl = String(url || '').toLowerCase();

    if (!loweredName || !loweredUrl) return true;
    if (loweredName === 'url') return true;
    if (loweredName.includes('ortak ders')) return true;
    if (loweredName.includes('ataturk ilkeleri ve inkilap tarihi')) return true;
    if (loweredName === 'turk dili -') return true;
    if (loweredName === 'ingilizce -') return true;

    return false;
}

function isTableHeader(left, right) {
    const joined = toAsciiText(`${left} ${right}`).replace(/\s+/g, '');
    return joined.includes('bolumadiurl') || joined.includes('dersadiurl');
}

function isHeaderOrIntro(text) {
    const value = toAsciiText(text);
    const compact = value.replace(/\s+/g, '');
    if (!value) return true;
    return shouldSkipLine(value) || compact.includes('asagida') || compact.includes('urllistesi') || compact.includes('bulunmaktad');
}

function rowToText(items) {
    return normalizeWhitespace(items.map((entry) => entry.str).join(' '));
}

async function extractPdfRows(filePath) {
    const { readFileSync } = require('fs');
    const { getDocument } = await import(PDF_MODULE_PATH);
    const data = new Uint8Array(readFileSync(filePath));
    const doc = await getDocument({ data }).promise;
    const rows = [];

    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
        const page = await doc.getPage(pageNumber);
        const content = await page.getTextContent();
        const lineMap = new Map();
        const urlCandidateXs = [];

        for (const item of content.items) {
            const y = Math.round(item.transform[5]);
            const x = item.transform[4];
            if (!lineMap.has(y)) lineMap.set(y, []);
            lineMap.get(y).push({ x, str: item.str });
            if (String(item.str).includes('https://') || String(item.str).includes('lolonolo.com')) {
                urlCandidateXs.push(x);
            }
        }

        const splitX = urlCandidateXs.length > 0 ? Math.min(...urlCandidateXs) - 12 : 260;
        const sortedYs = [...lineMap.keys()].sort((a, b) => b - a);
        for (const y of sortedYs) {
            const items = lineMap.get(y).sort((a, b) => a.x - b.x);
            const leftItems = items.filter((item) => item.x < splitX);
            const rightItems = items.filter((item) => item.x >= splitX);
            const left = rowToText(leftItems);
            const right = rowToText(rightItems);
            if (left || right) rows.push({ left, right });
        }
    }

    return rows;
}

function parseDepartmentSeedsFromRows(universityConfig, rows) {
    const seeds = [];
    const pendingNameParts = [];
    let currentDraft = null;
    let seenHeader = false;

    const flushRecord = (draft) => {
        if (!draft) return;
        const name = cleanName(draft.nameParts.join(' '));
        const cleanedUrl = cleanUrl(draft.urlParts.join(''));
        if (shouldIgnoreRecord(name, cleanedUrl)) return;

        const seed = DepartmentSeedSchema.parse({
            university_key: universityConfig.key,
            university_name: universityConfig.name,
            department_name: name,
            department_url: cleanedUrl,
            source_pdf: universityConfig.pdfPath
        });

        seeds.push(seed);
    };

    for (const row of rows) {
        const left = cleanName(row.left);
        const right = cleanName(row.right);

        if (isTableHeader(left, right)) {
            seenHeader = true;
            pendingNameParts.length = 0;
            continue;
        }

        if (!seenHeader || (isHeaderOrIntro(left) && isHeaderOrIntro(right))) {
            continue;
        }

        const hasUrlStart = right.includes('https://');

        if (hasUrlStart) {
            if (currentDraft) {
                flushRecord(currentDraft);
            }

            currentDraft = { nameParts: [], urlParts: [right] };

            if (pendingNameParts.length > 0) {
                currentDraft.nameParts.push(...pendingNameParts);
                pendingNameParts.length = 0;
            }

            if (left && !isHeaderOrIntro(left)) {
                currentDraft.nameParts.push(left);
            }

            if (currentDraft.nameParts.length > 0 && !cleanUrl(currentDraft.urlParts.join('')).endsWith('-')) {
                flushRecord(currentDraft);
                currentDraft = null;
            }
            continue;
        }

        if (!currentDraft) {
            if (left && !isHeaderOrIntro(left)) {
                pendingNameParts.push(left);
            }
            continue;
        }

        if (left && !isHeaderOrIntro(left)) {
            currentDraft.nameParts.push(left);
        }

        if (right) {
            currentDraft.urlParts.push(right);
        }

        if (currentDraft.nameParts.length > 0 && !cleanUrl(currentDraft.urlParts.join('')).endsWith('-')) {
            flushRecord(currentDraft);
            currentDraft = null;
        }
    }

    if (currentDraft) {
        flushRecord(currentDraft);
    }

    return dedupeSeeds(seeds);
}

function dedupeSeeds(seeds) {
    const seen = new Set();
    return seeds.filter((seed) => {
        const key = `${seed.university_key}::${seed.department_url}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

async function buildDepartmentSeeds() {
    const allSeeds = [];
    const summaries = [];

    for (const universityConfig of UNIVERSITY_SEED_CONFIG) {
        if (!fs.existsSync(universityConfig.pdfPath)) {
            throw new Error(`PDF not found: ${universityConfig.pdfPath}`);
        }

        const rows = await extractPdfRows(universityConfig.pdfPath);
        const seeds = parseDepartmentSeedsFromRows(universityConfig, rows);
        allSeeds.push(...seeds);
        summaries.push({
            university_key: universityConfig.key,
            university_name: universityConfig.name,
            seed_count: seeds.length
        });
    }

    return {
        generated_at: new Date().toISOString(),
        summaries,
        seeds: allSeeds
    };
}

module.exports = {
    buildDepartmentSeeds,
    extractPdfRows,
    parseDepartmentSeedsFromRows,
    cleanName,
    cleanUrl,
    normalizeWhitespace,
    toAsciiText
};
