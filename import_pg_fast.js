require('dotenv').config({ path: '.env.production' });
const { pool } = require('./db-v2');
const fs = require('fs');

async function importDataFast() {
    const client = await pool.connect();
    try {
        console.log('Loading payload_batch.json...');
        const payload = JSON.parse(fs.readFileSync('payload_batch.json', 'utf8'));
        const quizzes = payload.QUIZZES || {};

        console.log('Clearing old exams and questions...');
        await client.query('BEGIN');
        await client.query('DELETE FROM user_answers');
        await client.query('DELETE FROM questions');
        await client.query('DELETE FROM exams');

        let examCount = 0;
        let qCount = 0;

        // Cache courses to reduce DB queries
        const courseCache = {};

        for (const [key, data] of Object.entries(quizzes)) {
            const title = data.title || '';
            const qs = data.qs || [];
            if (!qs.length) continue;

            let courseName = title;
            let year = 'Bilinmiyor';
            let term = 'Bilinmiyor';
            let type = 'Çıkmış Sorular';

            if (title.includes(' — ')) {
                const parts = title.split(' — ');
                courseName = parts[0].trim();
                const meta = parts[1].trim();
                const yearMatch = meta.match(/(20\d{2}[-]?\d{2})/);
                if (yearMatch) year = yearMatch[1];
                if (meta.toLowerCase().includes('vize')) type = 'Vize';
                else if (meta.toLowerCase().includes('final')) type = 'Final';
                else if (meta.toLowerCase().includes('butunleme') || meta.toLowerCase().includes('bütünleme')) type = 'Bütünleme';

                if (meta.toLowerCase().includes('güz') || meta.toLowerCase().includes('guz')) term = 'Güz';
                else if (meta.toLowerCase().includes('bahar')) term = 'Bahar';
            }

            let uniLike = '%';
            if (key.includes('auzef')) uniLike = '%AUZEF%';
            else if (key.includes('anadolu')) uniLike = '%Anadolu%';
            else if (key.includes('ataturk')) uniLike = '%Atatürk%';

            const cacheKey = courseName + '|' + uniLike;
            let courseId = courseCache[cacheKey];

            if (!courseId) {
                const cRes = await client.query(`
                    SELECT c.id FROM courses c
                    JOIN departments d ON c.department_id = d.id
                    JOIN universities u ON d.university_id = u.id
                    WHERE c.name = $1 AND u.name LIKE $2 LIMIT 1
                `, [courseName, uniLike]);

                if (cRes.rows.length > 0) courseId = cRes.rows[0].id;
                else {
                    const anyCRes = await client.query('SELECT id FROM courses WHERE name = $1 LIMIT 1', [courseName]);
                    if (anyCRes.rows.length > 0) courseId = anyCRes.rows[0].id;
                    else {
                        const dRes = await client.query('SELECT id FROM departments LIMIT 1');
                        if (dRes.rows.length > 0) {
                            const insertC = await client.query('INSERT INTO courses (department_id, name) VALUES ($1, $2) RETURNING id', [dRes.rows[0].id, courseName]);
                            courseId = insertC.rows[0].id;
                        }
                    }
                }
                courseCache[cacheKey] = courseId;
            }

            if (!courseId) continue;

            const eRes = await client.query(
                'INSERT INTO exams (course_id, year, term, type) VALUES ($1, $2, $3, $4) RETURNING id',
                [courseId, year, term, type]
            );
            const examId = eRes.rows[0].id;
            examCount++;

            // Batch insert questions
            const letters = ['A', 'B', 'C', 'D', 'E'];
            const values = [];
            const queryParams = [examId];
            let paramIdx = 2; // $1 is examId

            for (const q of qs) {
                if (!q.q || !q.o || q.o.length < 2) continue;
                let optionsObj = {};
                for (let i = 0; i < q.o.length; i++) {
                    optionsObj[letters[i]] = q.o[i];
                }
                const correctLetter = letters[q.a] || 'A';
                optionsObj.correct = correctLetter;
                const explanation = q.exp || `Doğru Cevap: ${correctLetter}`;

                values.push(`($1, $${paramIdx++}, $${paramIdx++}, $${paramIdx++})`);
                queryParams.push(q.q, JSON.stringify(optionsObj), explanation);
                qCount++;
            }

            if (values.length > 0) {
                await client.query(`INSERT INTO questions (exam_id, question_text, options, explanation) VALUES ${values.join(', ')}`, queryParams);
            }

            if (examCount % 100 === 0) console.log(`Imported ${examCount} exams...`);
        }

        await client.query('COMMIT');
        console.log(`✅ Import Fast finished! Created ${examCount} exams and ${qCount} questions.`);

    } catch (err) {
        await client.query('ROLLBACK');
        console.error('Import failed:', err);
    } finally {
        client.release();
        pool.end();
    }
}

importDataFast();
