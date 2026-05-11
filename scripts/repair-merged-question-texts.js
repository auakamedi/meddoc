const { pool, query, closePool } = require('../db-v2');
const { crawlExam } = require('../scraper/lolonolo-crawler');

const SUSPICIOUS_PATTERN = '[A-Za-zÇĞİÖŞÜçğıöşü]{15,}';

async function replaceExamQuestions(exam) {
    const crawlResult = await crawlExam({
        title: exam.title,
        exam_name: exam.title,
        exam_url: exam.source_url
    });

    if (!crawlResult.questions.length) {
        return { repaired: false, reason: 'no_questions' };
    }

    const dedupedQuestions = [];
    const seenQuestionNos = new Set();
    for (const question of crawlResult.questions) {
        const key = Number(question.question_no || 0);
        if (!key || seenQuestionNos.has(key)) continue;
        seenQuestionNos.add(key);
        dedupedQuestions.push(question);
    }

    if (!dedupedQuestions.length) {
        return { repaired: false, reason: 'no_unique_questions' };
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('DELETE FROM questions WHERE exam_id = $1', [exam.id]);

        for (const question of dedupedQuestions) {
            await client.query(`
                INSERT INTO questions (
                    exam_id, question_no, question_text, options, option_a, option_b, option_c, option_d, option_e,
                    correct_option, source_hash, explanation, created_at, updated_at
                )
                VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10,$11,NULL,NOW(),NOW())
            `, [
                exam.id,
                question.question_no,
                question.question_text,
                JSON.stringify([
                    question.option_a,
                    question.option_b,
                    question.option_c,
                    question.option_d,
                    question.option_e
                ].filter((value) => value !== undefined && value !== null && String(value).trim() !== '')),
                question.option_a,
                question.option_b,
                question.option_c,
                question.option_d,
                question.option_e,
                question.correct_option,
                question.source_hash
            ]);
        }

        await client.query(`
            UPDATE exams
            SET question_count = $2,
                updated_at = NOW()
            WHERE id = $1
        `, [exam.id, dedupedQuestions.length]);

        await client.query('COMMIT');
        return { repaired: true, count: dedupedQuestions.length, parser: crawlResult.parser };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function main() {
    const result = await query(`
        SELECT DISTINCT e.id, e.title, e.source_url
        FROM exams e
        JOIN questions q ON q.exam_id = e.id
        WHERE e.source_url IS NOT NULL
          AND (
              q.question_text ~ $1
              OR q.option_a ~ $1
              OR q.option_b ~ $1
              OR q.option_c ~ $1
              OR q.option_d ~ $1
              OR COALESCE(q.option_e, '') ~ $1
          )
        ORDER BY e.title
    `, [SUSPICIOUS_PATTERN]);

    const summary = {
        matched_exams: result.rows.length,
        repaired_exams: 0,
        repaired_questions: 0,
        skipped: []
    };

    for (const exam of result.rows) {
        try {
            const repairResult = await replaceExamQuestions(exam);
            if (!repairResult.repaired) {
                summary.skipped.push({ exam_id: exam.id, title: exam.title, reason: repairResult.reason });
                continue;
            }
            summary.repaired_exams += 1;
            summary.repaired_questions += repairResult.count;
        } catch (error) {
            summary.skipped.push({ exam_id: exam.id, title: exam.title, reason: error.message });
        }
    }

    console.log(JSON.stringify(summary, null, 2));
}

main()
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    })
    .finally(async () => {
        await closePool().catch(() => {});
    });
