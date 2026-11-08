function toAsciiSearchText(value) {
    return String(value || '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[ıİ]/g, 'i')
        .replace(/[ğĞ]/g, 'g')
        .replace(/[üÜ]/g, 'u')
        .replace(/[şŞ]/g, 's')
        .replace(/[öÖ]/g, 'o')
        .replace(/[çÇ]/g, 'c')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}

function slugify(value) {
    return toAsciiSearchText(value)
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .trim();
}

function normalizeSemesterLabel(value) {
    const text = toAsciiSearchText(value);
    if (text.includes('guz')) return 'guz';
    if (text.includes('bahar')) return 'bahar';
    if (text.includes('yaz')) return 'yaz';
    return null;
}

function buildYearLabel(yearNumber, semester) {
    const semesterLabel = {
        guz: 'Guz',
        bahar: 'Bahar',
        yaz: 'Yaz'
    }[semester];

    if (!semesterLabel || !Number.isInteger(yearNumber)) return null;
    return `${yearNumber}. Yil ${semesterLabel}`;
}

function normalizeExamType(value) {
    const text = toAsciiSearchText(value);
    if (text.includes('vize') || text.includes('ara sinav')) return 'vize';
    if (text.includes('final')) return 'final';
    if (/\b(?:butunleme|but)\b/.test(text)) return 'butunleme';
    if (/\b(?:tek ders|uc ders|mezuniyet)\b/.test(text)) return 'tek_ders';
    if (text.includes('yaz okulu')) return 'yaz_okulu';
    return 'diger';
}

function normalizeAcademicYear(value) {
    const text = String(value || '');
    const match = text.match(/(20\d{2})\s*[-/]\s*(\d{2,4})/);
    if (!match) {
        const singleYearMatch = text.match(/\b(20\d{2})\b/);
        if (!singleYearMatch) return null;

        const year = Number(singleYearMatch[1]);
        return {
            exam_year_label: String(year),
            exam_year_start: year,
            exam_year_end: year
        };
    }

    const start = Number(match[1]);
    let end = Number(match[2]);
    if (end < 100) {
        end = Number(String(start).slice(0, 2) + String(end).padStart(2, '0'));
    }

    return {
        exam_year_label: `${start}-${String(end).slice(-2)}`,
        exam_year_start: start,
        exam_year_end: end
    };
}

function cleanInlineQuestionText(value) {
    return String(value || '')
        .replace(/\r/g, '')
        .replace(/\u00a0/g, ' ')
        .replace(/([A-Za-zÇĞİÖŞÜçğıöşü]+)([’'](?:nın|nin|nun|nün|na|ne|da|de|ta|te|dan|den))([A-Za-zÇĞİÖŞÜçğıöşü])/gu, '$1$2 $3')
        .replace(/sıkgerçekleşir/giu, 'sık gerçekleşir')
        .replace(/hiçbirzaman/giu, 'hiçbir zaman')
        .replace(/nezamandır/giu, 'ne zamandır')
        .replace(/([a-zçğıöşü])([A-ZÇĞİÖŞÜ])/g, '$1 $2')
        .replace(/([A-ZÇĞİÖŞÜa-zçğıöşü])([0-9])/g, '$1 $2')
        .replace(/([0-9])([A-ZÇĞİÖŞÜa-zçğıöşü])/g, '$1 $2')
        .replace(/\s+/g, ' ')
        .trim();
}

function applyKnownQuestionSpacingFixes(value) {
    return String(value || '')
        .replace(/s\u0131kger\u00e7ekle\u015fir/giu, 's\u0131k ger\u00e7ekle\u015fir')
        .replace(/hi\u00e7birzaman/giu, 'hi\u00e7bir zaman')
        .replace(/nezamand\u0131r/giu, 'ne zamand\u0131r')
        .replace(/sa\u011fl\u0131kg\u00fcvences/giu, 'sa\u011fl\u0131k g\u00fcvences')
        .replace(/ilerledik\u00e7esa\u011fl\u0131k/giu, 'ilerledik\u00e7e sa\u011fl\u0131k')
        .replace(/olanlar\u0131ny\u00fczdes/giu, 'olanlar\u0131n y\u00fczdes')
        .replace(/bo\u015flu\u011fauygun/giu, 'bo\u015flu\u011fa uygun');
}

function cleanInlineQuestionText(value) {
    return applyKnownQuestionSpacingFixes(
        String(value || '')
            .replace(/\r/g, '')
            .replace(/\u00a0/g, ' ')
            .replace(/([A-Za-z\u00c7\u011e\u0130\u00d6\u015e\u00dc\u00e7\u011f\u0131\u00f6\u015f\u00fc]+)([’'](?:n\u0131n|nin|nun|n\u00fcn|na|ne|da|de|ta|te|dan|den))([A-Za-z\u00c7\u011e\u0130\u00d6\u015e\u00dc\u00e7\u011f\u0131\u00f6\u015f\u00fc])/gu, '$1$2 $3')
            .replace(/([a-z\u00e7\u011f\u0131\u00f6\u015f\u00fc])([A-Z\u00c7\u011e\u0130\u00d6\u015e\u00dc])/g, '$1 $2')
            .replace(/([A-Z\u00c7\u011e\u0130\u00d6\u015e\u00dca-z\u00e7\u011f\u0131\u00f6\u015f\u00fc])([0-9])/g, '$1 $2')
            .replace(/([0-9])([A-Z\u00c7\u011e\u0130\u00d6\u015e\u00dca-z\u00e7\u011f\u0131\u00f6\u015f\u00fc])/g, '$1 $2')
            .replace(/\s+/g, ' ')
            .trim()
    );
}

function buildExamTitle(label, yearLabel) {
    const cleanLabel = cleanInlineQuestionText(String(label || ''));
    if (!yearLabel) return cleanLabel;

    const startsWithYear = cleanLabel.startsWith(yearLabel);
    return startsWithYear ? cleanLabel : `${yearLabel} ${cleanLabel}`;
}

module.exports = {
    toAsciiSearchText,
    slugify,
    normalizeSemesterLabel,
    buildYearLabel,
    normalizeExamType,
    normalizeAcademicYear,
    cleanInlineQuestionText,
    buildExamTitle
};
