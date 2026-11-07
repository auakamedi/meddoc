const fs = require('fs');
const path = require('path');
const { createScraperHttpClient } = require('../scraper/http-client');
const { discoverUniversities, discoverDepartments } = require('../scraper/live-discovery');

async function main() {
    const outputDir = path.join(__dirname, '..', 'scraper');
    const outputPath = path.join(outputDir, 'department-seeds.generated.json');

    const http = createScraperHttpClient({ allowedHosts: ['lolonolo.com','www.lolonolo.com'] });
    const universities = discoverUniversities(await http.fetchHtml('https://lolonolo.com/'));
    const payload = { generated_at: new Date().toISOString(), source: 'live-directory', summaries: [], seeds: [] };
    for (const university of universities) {
        const seeds = discoverDepartments(await http.fetchHtml(university.baseUrl), university);
        if (!seeds.length) throw new Error(`Canlı bölüm listesi bulunamadı: ${university.baseUrl}`);
        payload.seeds.push(...seeds);
        payload.summaries.push({ university_key: university.key, university_name: university.name, seed_count: seeds.length });
    }
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(outputPath, JSON.stringify(payload, null, 2), 'utf8');

    console.log(`Department seeds generated: ${outputPath}`);
    for (const summary of payload.summaries) {
        console.log(`${summary.university_key}: ${summary.seed_count}`);
    }
    console.log(`TOTAL: ${payload.seeds.length}`);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
