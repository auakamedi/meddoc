require('dotenv').config({ path: '.env.production' });
const { pool } = require('./db-v2');
const fs = require('fs');

async function importData() {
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

        for (const [key, data] of Object.entries(quizzes)) {
            const title = data.title || '';
            const qs = data.qs || [];
            if (!qs.length) continue;

            // Parse title: "A.İ. ve İnk. Tarihi 1 — 2025-26 Vize Soruları"
            let courseName = title;
            let year = 'Bilinmiyor';
            let term = 'Bilinmiyor';
            let type = 'Çıkmış Sorular';

            if (title.includes(' — ')) {
                const parts = title.split(' — ');
                courseName = parts[0].trim();
                const meta = parts[1].trim(); // "2025-26 Vize Soruları"

                const yearMatch = meta.match(/(20\d{2}[-]?\d{2})/);
                if (yearMatch) year = yearMatch[1];

                if (meta.toLowerCase().includes('vize')) type = 'Vize';
                else if (meta.toLowerCase().includes('final')) type = 'Final';
                else if (meta.toLowerCase().includes('bütünleme') || meta.toLowerCase().includes('butunleme')) type = 'Bütünleme';

                if (meta.toLowerCase().includes('güz') || meta.toLowerCase().includes('guz')) term = 'Güz';
                else if (meta.toLowerCase().includes('bahar')) term = 'Bahar';
            }

            // Determine University
            let uniLike = '%';
            if (key.includes('auzef')) uniLike = '%AUZEF%';
            else if (key.includes('anadolu')) uniLike = '%Anadolu%';
            else if (key.includes('ataturk')) uniLike = '%Atatürk%';

            // Find a course to attach this exam to
            const cRes = await client.query(`
                SELECT c.id FROM courses c
                JOIN departments d ON c.department_id = d.id
                JOIN universities u ON d.university_id = u.id
                WHERE c.name = $1 AND u.name LIKE $2
                LIMIT 1
            `, [courseName, uniLike]);

            let courseId;
            if (cRes.rows.length > 0) {
                courseId = cRes.rows[0].id;
            } else {
                // If course not found in that university, try any university
                const anyCRes = await client.query('SELECT id FROM courses WHERE name = $1 LIMIT 1', [courseName]);
                if (anyCRes.rows.length > 0) courseId = anyCRes.rows[0].id;
                else {
                    // Create dummy course in the first department found
                    const dRes = await client.query('SELECT id FROM departments LIMIT 1');
                    if (dRes.rows.length > 0) {
                        const insertC = await client.query('INSERT INTO courses (department_id, name) VALUES ($1, $2) RETURNING id', [dRes.rows[0].id, courseName]);
                        courseId = insertC.rows[0].id;
                    }
                }
            }

            if (!courseId) continue;

            // Insert Exam
            const eRes = await client.query(
                'INSERT INTO exams (course_id, year, term, type) VALUES ($1, $2, $3, $4) RETURNING id',
                [courseId, year, term, type]
            );
            const examId = eRes.rows[0].id;
            examCount++;

            // Insert Questions
            for (const q of qs) {
                if (!q.q || !q.o || q.o.length < 2) continue;

                // Construct options matching the frontend / format
                // In db-v2.js questions.options is JSON
                // The frontend likes { A: '...', B: '...', C: '...', D: '...', E: '...', correct: 'A' }
                const letters = ['A', 'B', 'C', 'D', 'E'];
                let optionsObj = {};
                for (let i = 0; i < q.o.length; i++) {
                    optionsObj[letters[i]] = q.o[i];
                }
                const correctLetter = letters[q.a];
                optionsObj.correct = correctLetter;

                const explanation = q.exp || `Doğru Cevap: ${correctLetter}`;

                await client.query(
                    'INSERT INTO questions (exam_id, question_text, options, explanation) VALUES ($1, $2, $3, $4)',
                    [examId, q.q, JSON.stringify(optionsObj), explanation]
                );
                qCount++;
            }

            if (examCount % 100 === 0) console.log(`Imported ${examCount} exams...`);
        }

        await client.query('COMMIT');
        console.log(`✅ Import finished! Created ${examCount} exams and ${qCount} questions.`);

    } catch (err) {
        await client.query('ROLLBACK');
        console.error('Import failed:', err);
    } finally {
        client.release();
        pool.end();
    }
}

importData();
