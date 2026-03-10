const { loadCanonicalSeeds, crawlDepartment, crawlCourse, crawlExam } = require('../scraper/lolonolo-crawler');

async function main() {
    const seeds = loadCanonicalSeeds();
    const seed = seeds[0];
    if (!seed) {
        throw new Error('No department seeds found.');
    }

    const department = await crawlDepartment(seed, { retries: 1, retryDelayMs: 500 });
    const course = department.courses.find((item) => item.course_name && item.course_url);
    if (!course) {
        throw new Error('No course found on preview department.');
    }

    const courseResult = await crawlCourse(course, { retries: 1, retryDelayMs: 500 });
    const exam = courseResult.exams.find((item) => item.exam_url);

    console.log(`[department] ${department.department.department_name}`);
    console.log(`courses: ${department.courses.length}`);
    console.log(`[course] ${course.course_name}`);
    console.log(`exams: ${courseResult.exams.length}`);

    if (!exam) {
        console.log('No exam found for preview course.');
        return;
    }

    const examResult = await crawlExam(exam, { retries: 1, retryDelayMs: 500 });
    console.log(`[exam] ${exam.title}`);
    console.log(`questions: ${examResult.questions.length}`);
    examResult.questions.slice(0, 3).forEach((question, index) => {
        console.log(`${index + 1}. ${question.question_text}`);
        console.log(`A) ${question.option_a}`);
        console.log(`B) ${question.option_b}`);
        console.log(`C) ${question.option_c}`);
        console.log(`D) ${question.option_d}`);
        console.log(`E) ${question.option_e}`);
        console.log(`Dogru: ${question.correct_option}`);
    });
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
