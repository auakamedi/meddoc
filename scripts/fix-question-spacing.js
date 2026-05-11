const { query, closePool } = require('../db-v2');
const { cleanInlineQuestionText } = require('../scraper/normalize');

function normalizeOptionArray(value) {
    if (!Array.isArray(value)) return value;
    return value.map((item) => cleanInlineQuestionText(item));
}

async function main() {
    const result = await query(`
        SELECT id, question_text, option_a, option_b, option_c, option_d, option_e, options
        FROM questions
    `);

    let updatedCount = 0;

    for (const row of result.rows) {
        const nextQuestionText = cleanInlineQuestionText(row.question_text);
        const nextOptionA = cleanInlineQuestionText(row.option_a);
        const nextOptionB = cleanInlineQuestionText(row.option_b);
        const nextOptionC = cleanInlineQuestionText(row.option_c);
        const nextOptionD = cleanInlineQuestionText(row.option_d);
        const nextOptionE = row.option_e == null ? null : cleanInlineQuestionText(row.option_e);
        const nextOptions = normalizeOptionArray(row.options);

        const changed = nextQuestionText !== row.question_text
            || nextOptionA !== row.option_a
            || nextOptionB !== row.option_b
            || nextOptionC !== row.option_c
            || nextOptionD !== row.option_d
            || nextOptionE !== row.option_e
            || JSON.stringify(nextOptions) !== JSON.stringify(row.options);

        if (!changed) continue;

        await query(`
            UPDATE questions
            SET question_text = $2,
                option_a = $3,
                option_b = $4,
                option_c = $5,
                option_d = $6,
                option_e = $7,
                options = $8::jsonb,
                updated_at = NOW()
            WHERE id = $1
        `, [
            row.id,
            nextQuestionText,
            nextOptionA,
            nextOptionB,
            nextOptionC,
            nextOptionD,
            nextOptionE,
            JSON.stringify(nextOptions || [])
        ]);

        updatedCount += 1;
    }

    console.log(JSON.stringify({
        total: result.rows.length,
        updated: updatedCount
    }, null, 2));
}

main()
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    })
    .finally(async () => {
        await closePool().catch(() => {});
    });
