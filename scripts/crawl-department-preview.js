const { loadCanonicalSeeds, crawlDepartment } = require('../scraper/lolonolo-crawler');

async function main() {
    const limit = Number(process.env.PREVIEW_LIMIT || 1);
    const seeds = loadCanonicalSeeds().slice(0, limit);

    for (const seed of seeds) {
        const result = await crawlDepartment(seed, { retries: 1, retryDelayMs: 500 });
        console.log(`\n[department] ${result.department.department_name}`);
        console.log(`title: ${result.page_title}`);
        console.log(`courses: ${result.courses.length}`);
        result.courses.slice(0, 20).forEach((course, index) => {
            console.log(`${String(index + 1).padStart(2, '0')} ${course.year_label} :: ${course.course_name} :: ${course.course_url}`);
        });
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
