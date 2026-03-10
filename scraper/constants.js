const path = require('path');

const UNIVERSITY_SEED_CONFIG = [
    {
        key: 'AUZEF',
        name: 'Istanbul Universitesi AUZEF',
        shortName: 'AUZEF',
        baseUrl: 'https://lolonolo.com/auzef/',
        pdfPath: path.resolve('C:/Users/Hp/Downloads/auzef_bolum_listesi.pdf')
    },
    {
        key: 'ANADOLU_AOF',
        name: 'Anadolu Universitesi AOF',
        shortName: 'Anadolu AOF',
        baseUrl: 'https://lolonolo.com/anadolu-aof/',
        pdfPath: path.resolve('C:/Users/Hp/Downloads/anadolu_aof_bolum_listesi.pdf')
    },
    {
        key: 'ATATURK_AOF',
        name: 'Ataturk Universitesi AOF',
        shortName: 'Ataturk AOF',
        baseUrl: 'https://lolonolo.com/ataturk-aof/',
        pdfPath: path.resolve('C:/Users/Hp/Downloads/ataturk_aof_bolum_listesi.pdf')
    }
];

const SEMESTER_KEYS = ['guz', 'bahar', 'yaz'];
const EXAM_TYPES = ['vize', 'final', 'butunleme', 'tek_ders', 'yaz_okulu', 'diger'];

module.exports = {
    UNIVERSITY_SEED_CONFIG,
    SEMESTER_KEYS,
    EXAM_TYPES
};
