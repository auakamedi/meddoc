const fs = require('fs');
const path = require('path');
const { buildDepartmentSeeds } = require('../scraper/pdf-seeds');

async function main() {
    const outputDir = path.join(__dirname, '..', 'scraper');
    const outputPath = path.join(outputDir, 'department-seeds.generated.json');

    const payload = await buildDepartmentSeeds();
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
