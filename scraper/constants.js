const path = require('path');

function resolvePdfPath(fileName) {
    const overrideDir = process.env.SCRAPER_PDF_DIR;
    if (overrideDir) {
        return path.resolve(overrideDir, fileName);
    }
    return path.resolve(`C:/Users/Hp/Downloads/${fileName}`);
}

const UNIVERSITY_SEED_CONFIG = [
    {
        key: 'ANKUZEF',
        name: 'Ankara Üniversitesi ANKUZEF',
        shortName: 'ANKUZEF',
        baseUrl: 'https://lolonolo.com/ankuzef/'
    },
    {
        key: 'AUZEF',
        name: 'Istanbul Universitesi AUZEF',
        shortName: 'AUZEF',
        baseUrl: 'https://lolonolo.com/auzef/',
        pdfPath: resolvePdfPath('auzef_bolum_listesi.pdf')
    },
    {
        key: 'ANADOLU_AOF',
        name: 'Anadolu Universitesi AOF',
        shortName: 'Anadolu AOF',
        baseUrl: 'https://lolonolo.com/anadolu-aof/',
        pdfPath: resolvePdfPath('anadolu_aof_bolum_listesi.pdf')
    },
    {
        key: 'ATATURK_AOF',
        name: 'Ataturk Universitesi AOF',
        shortName: 'Ataturk AOF',
        baseUrl: 'https://lolonolo.com/ataturk-aof/',
        pdfPath: resolvePdfPath('ataturk_aof_bolum_listesi.pdf')
    }
];

const SEMESTER_KEYS = ['guz', 'bahar', 'yaz'];
const EXAM_TYPES = ['vize', 'final', 'butunleme', 'tek_ders', 'yaz_okulu', 'diger'];

module.exports = {
    UNIVERSITY_SEED_CONFIG,
    SEMESTER_KEYS,
    EXAM_TYPES
};
