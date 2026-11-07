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
        baseUrl: 'https://lolonolo.com/auzef/'
    },
    {
        key: 'ANADOLU_AOF',
        name: 'Anadolu Universitesi AOF',
        shortName: 'Anadolu AOF',
        baseUrl: 'https://lolonolo.com/anadolu-aof/'
    },
    {
        key: 'ATATURK_AOF',
        name: 'Ataturk Universitesi AOF',
        shortName: 'Ataturk AOF',
        baseUrl: 'https://lolonolo.com/ataturk-aof/'
    }
];

const SEMESTER_KEYS = ['guz', 'bahar', 'yaz'];
const EXAM_TYPES = ['vize', 'final', 'butunleme', 'tek_ders', 'yaz_okulu', 'diger'];

module.exports = {
    UNIVERSITY_SEED_CONFIG,
    SEMESTER_KEYS,
    EXAM_TYPES
};
