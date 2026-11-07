const { slugify } = require('./normalize');
const { DepartmentSeedSchema } = require('./schemas');

const PHRASE_FIXES = [
    [/\bAuzefsosyoloji\b/gi, 'Sosyoloji'],
    [/\bCocukgelisimi\b/gi, 'Çocuk Gelişimi'],
    [/\bOn\s*Lisans\b/gi, 'Ön Lisans'],
    [/\bOnlisans\b/gi, 'Ön Lisans'],
    [/\bLisans\s*Tamamlama\b/gi, 'Lisans Tamamlama'],
    [/\bWeb Tasarimi ve Kodlama\b/gi, 'Web Tasarımı ve Kodlama'],
    [/\bTibbi Dokumantasyon ve Sekreterlik\b/gi, 'Tıbbi Dokümantasyon ve Sekreterlik'],
    [/\bCografi Bilgi Sistemleri\b/gi, 'Coğrafi Bilgi Sistemleri'],
    [/\bIs Sagligi ve Guvenligi\b/gi, 'İş Sağlığı ve Güvenliği'],
    [/\bIsletme\b/gi, 'İşletme'],
    [/\bIktisat\b/gi, 'İktisat'],
    [/\bIlahiyat\b/gi, 'İlahiyat'],
    [/\bIngilizce\b/gi, 'İngilizce'],
    [/\bTurk\b/gi, 'Türk'],
    [/\bCocuk\b/gi, 'Çocuk'],
    [/\bYonetimi\b/gi, 'Yönetimi'],
    [/\bSaglik\b/gi, 'Sağlık'],
    [/\bYasli\b/gi, 'Yaşlı'],
    [/\bCalisma\b/gi, 'Çalışma'],
    [/\bGorsel\b/gi, 'Görsel'],
    [/\bBilisim\b/gi, 'Bilişim'],
    [/\bIliskiler\b/gi, 'İlişkiler'],
    [/\bIletisim\b/gi, 'İletişim'],
    [/\bProgramciligi\b/gi, 'Programcılığı'],
    [/\bReklamcilik\b/gi, 'Reklamcılık'],
    [/\bSigortacilik\b/gi, 'Sigortacılık'],
    [/\bFotografcilik\b/gi, 'Fotoğrafçılık'],
    [/\bAsistanligi\b/gi, 'Asistanlığı'],
    [/\bIsletmeciligi\b/gi, 'İşletmeciliği']
];

const BLOCKED_SLUG_PATTERNS = [
    /^ataturk-ilkeleri-ve-inkilap-tarihi-?$/,
    /^yabanci-dil-?$/,
    /^turk-dili-?$/,
    /^ingilizce-?$/,
    /^ortak-ders/
];

const EXCLUDED_DEPARTMENT_URLS = new Set([
    'https://lolonolo.com/anadolu-aof/aof-cografi-bilgi-sistemleri-onlisans/',
    'https://lolonolo.com/anadolu-aof/aof-elektrik-enerjisi-uretim-iletim-ve-dagitimi-onlisans/',
    'https://lolonolo.com/anadolu-aof/aof-emlak-yonetimi-onlisans/',
    'https://lolonolo.com/anadolu-aof/aof-ev-idaresi-onlisans/',
    'https://lolonolo.com/anadolu-aof/aof-gorsel-iletisim-tasarimi-lisans/',
    'https://lolonolo.com/anadolu-aof/aof-kulturel-miras-ve-turizm-onlisans/',
    'https://lolonolo.com/anadolu-aof/aof-laborant-ve-veteriner-saglik-onlisans/',
    'https://lolonolo.com/anadolu-aof/aof-maliye-lisans/',
    'https://lolonolo.com/anadolu-aof/aof-menkul-kiymetler-ve-sermaye-piyasasi-onlisans/',
    'https://lolonolo.com/anadolu-aof/aof-perakende-satis-ve-magaza-yonetimi-onlisans/',
    'https://lolonolo.com/anadolu-aof/aof-radyo-ve-televizyon-programciligi-onlisans/',
    'https://lolonolo.com/anadolu-aof/aof-saglik-kurumlari-isletmeciligi-onlisans/',
    'https://lolonolo.com/anadolu-aof/aof-sivil-hava-ulastirma-isletmeciligi-onlisans/',
    'https://lolonolo.com/anadolu-aof/aof-sosyal-hizmet-lisans/',
    'https://lolonolo.com/anadolu-aof/aof-sosyal-hizmetler-onlisans/',
    'https://lolonolo.com/anadolu-aof/aof-turizm-ve-seyahat-hizmetleri-onlisans/',
    'https://lolonolo.com/anadolu-aof/aof-fotografcilik-ve-kameramanlik-onlisans/',
    'https://lolonolo.com/anadolu-aof/aof-medya-ve-iletisim-onlisans/',
    'https://lolonolo.com/anadolu-aof/aof-tarim-technolojisi-onlisans/',
    'https://lolonolo.com/anadolu-aof/aof-tarim-teknolojisi-onlisans/',
    'https://lolonolo.com/auzef/cografi-bilgi-sistemleri-on-lisans-uzaktan/',
    'https://lolonolo.com/auzef/perakende-satis-ve-magaza-yonetimi-app/',
    'https://lolonolo.com/auzef/uluslararasi-trade-ve-lojistik-yonetimi-lisans-app/',
    'https://lolonolo.com/auzef/medya-ve-iletisim-uzaktan-on-lisans-uzaktan/'
]);

function decodeMojibake(value) {
    let text = String(value || '');
    for (let i = 0; i < 3; i += 1) {
        if (!/[ÃÄÅ]/.test(text)) break;
        try {
            const decoded = Buffer.from(text, 'latin1').toString('utf8');
            if (decoded === text) break;
            text = decoded;
        } catch {
            break;
        }
    }
    return text;
}

function titleCase(value) {
    return String(value || '')
        .split(' ')
        .filter(Boolean)
        .map((word) => {
            const lower = word.toLocaleLowerCase('tr-TR');
            if (['ve', 'ile', 'veya'].includes(lower)) return lower;
            return lower.charAt(0).toLocaleUpperCase('tr-TR') + lower.slice(1);
        })
        .join(' ');
}

function normalizeSeedText(value) {
    let text = decodeMojibake(value)
        .normalize('NFKC')
        .replace(/\u00a0/g, ' ')
        .replace(/([a-zçğıöşü])([A-ZÇĞİÖŞÜ])/g, '$1 $2')
        .replace(/([A-ZÇĞİÖŞÜ])\s+([a-zçğıöşü])/g, '$1$2')
        .replace(/(?:\b[A-Za-zÇĞİÖŞÜçğıöşü]\b\s*){2,}/g, (match) => match.replace(/\s+/g, ''))
        .replace(/\s+/g, ' ')
        .trim();

    for (const [pattern, replacement] of PHRASE_FIXES) {
        text = text.replace(pattern, replacement);
    }

    return text
        .replace(/\(\s+/g, '(')
        .replace(/\s+\)/g, ')')
        .replace(/\s+-\s+/g, ' - ')
        .replace(/\s{2,}/g, ' ')
        .trim();
}

function normalizeSeedText(value) {
    let text = decodeMojibake(value)
        .normalize('NFKC')
        .replace(/\u00a0/g, ' ')
        .replace(/([a-z\u00e7\u011f\u0131\u00f6\u015f\u00fc])([A-Z\u00c7\u011e\u0130\u00d6\u015e\u00dc])/g, '$1 $2')
        .replace(/(?:\b[A-Za-z\u00c7\u011e\u0130\u00d6\u015e\u00dc\u00e7\u011f\u0131\u00f6\u015f\u00fc]\b\s*){2,}/g, (match) => match.replace(/\s+/g, ''))
        .replace(/\s+/g, ' ')
        .trim();

    for (const [pattern, replacement] of PHRASE_FIXES) {
        text = text.replace(pattern, replacement);
    }

    return text
        .replace(/\(\s+/g, '(')
        .replace(/\s+\)/g, ')')
        .replace(/\s+-\s+/g, ' - ')
        .replace(/\s{2,}/g, ' ')
        .trim();
}

function prettifySlugPart(part) {
    const map = {
        on: 'Ön',
        onlisans: 'Ön Lisans',
        lisans: 'Lisans',
        tamamlama: 'Tamamlama',
        uzaktan: 'Uzaktan',
        ve: 've'
    };

    const normalized = part.toLowerCase();
    if (map[normalized]) return map[normalized];
    return normalizeSeedText(part);
}

function deriveDepartmentNameFromUrl(url, universityKey) {
    const parsed = new URL(String(url));
    const rawSlug = parsed.pathname.split('/').filter(Boolean).pop() || '';
    const cleanedSlug = rawSlug
        .replace(/^(auzef|aof|ata-aof)-/, '')
        .replace(/-app$/, '')
        .replace(/-$/, '');

    const parts = cleanedSlug.split('-').filter(Boolean);
    const name = parts.map(prettifySlugPart).join(' ');
    const normalizedName = titleCase(normalizeSeedText(name));

    if (universityKey === 'ATATURK_AOF') {
        return normalizedName.replace(/^Ata Aöf\s+/i, '').trim();
    }

    return normalizedName;
}

function shouldDropSeed(url) {
    const normalizedUrl = String(url || '').trim().endsWith('/') ? String(url || '').trim() : `${String(url || '').trim()}/`;
    if (EXCLUDED_DEPARTMENT_URLS.has(normalizedUrl)) return true;

    const slug = new URL(normalizedUrl).pathname.split('/').filter(Boolean).pop() || '';
    return BLOCKED_SLUG_PATTERNS.some((pattern) => pattern.test(slug));
}

function canonicalizeDepartmentSeed(seed) {
    const parsed = DepartmentSeedSchema.parse(seed);
    if (parsed.source_pdf !== 'live-directory' && shouldDropSeed(parsed.department_url)) return null;

    const pdfName = titleCase(normalizeSeedText(parsed.department_name));
    const urlName = deriveDepartmentNameFromUrl(parsed.department_url, parsed.university_key);
    const departmentName = parsed.source_pdf === 'live-directory' ? normalizeSeedText(parsed.department_name) : urlName || pdfName;
    const departmentUrl = String(parsed.department_url).trim();

    return {
        ...parsed,
        department_name: departmentName,
        department_slug: slugify(departmentName),
        department_url: departmentUrl.endsWith('/') ? departmentUrl : `${departmentUrl}/`
    };
}

function canonicalizeDepartmentSeeds(seeds) {
    const deduped = new Map();

    for (const seed of seeds) {
        const normalized = canonicalizeDepartmentSeed(seed);
        if (!normalized) continue;
        deduped.set(`${normalized.university_key}::${normalized.department_url}`, normalized);
    }

    return [...deduped.values()];
}

module.exports = {
    canonicalizeDepartmentSeed,
    canonicalizeDepartmentSeeds,
    decodeMojibake,
    normalizeSeedText,
    deriveDepartmentNameFromUrl
};
