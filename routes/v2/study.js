const express = require('express');
const router = express.Router();
const { z } = require('zod');
const { authMiddleware } = require('../../middleware/v2/auth');
const { validate } = require('../../middleware/v2/validate');
const { query } = require('../../db-v2');
const {normalizeStoredQuestion}=require('../../services/question-presentation');

// GET Universities hierarchy
router.get('/universities', authMiddleware, async (req, res) => {
    try {
        const result = await query('SELECT * FROM universities WHERE is_active = true ORDER BY name ASC');
        res.json({ data: result.rows });
    } catch (e) {
        console.error('Universities fetch error:', e);
        res.status(500).json({ error: 'Veri çekilemedi.' });
    }
});

// This older API shares the same access checks and question projection as the web quiz.
router.get('/exams/:exam_id/questions', authMiddleware, (req, res) => {
    if (!z.string().uuid().safeParse(req.params.exam_id).success) return res.sendStatus(400);
    res.redirect(307, '/api/quiz/exam/' + req.params.exam_id);
});

// POST Question Attempt
const attemptSchema = z.object({
    body: z.object({
        question_id: z.string().uuid(),
        selected_option: z.string().max(10),
        is_correct: z.boolean(),
        time_spent_seconds: z.number().int().min(0).optional()
    })
});

router.post('/attempt', authMiddleware, validate(attemptSchema), async (req, res) => {
    try {
        const userId = req.user.id;
        const { question_id, selected_option, time_spent_seconds } = req.body;

        const question = await query(`
            SELECT q.* FROM questions q JOIN exams e ON e.id=q.exam_id AND e.is_active
            JOIN courses c ON c.id=e.course_id AND c.is_active
            JOIN departments d ON d.id=c.department_id AND d.is_active
            JOIN users u ON u.id=$2 AND (u.department_id=d.id OR
                (u.department_id IS NULL AND u.university_id=d.university_id) OR u.role='admin')
            WHERE q.id=$1
        `, [question_id,userId]);
        if (!question.rows.length) return res.status(404).json({error:'Soru bulunamadı.'});
        const normalized=normalizeStoredQuestion(question.rows[0]);
        if (!normalized.answerKnown) return res.json({success:true,scored:false});
        const selected = /^[A-Z]$/i.test(selected_option) ? normalized.labels.indexOf(selected_option.toUpperCase()) : /^\d+$/.test(selected_option) ? Number(selected_option) : -1;
        if(selected<0 || selected>=normalized.options.length) return res.status(400).json({error:'Geçersiz seçenek.'});
        const is_correct=selected===normalized.correctIdx;
        await query(`
            INSERT INTO user_question_attempts (user_id, question_id, selected_option, is_correct, time_spent_seconds)
            VALUES ($1, $2, $3, $4, $5)
        `, [userId, question_id, selected_option, is_correct, time_spent_seconds || 0]);

        res.status(201).json({ success: true });
    } catch (e) {
        console.error('Attempt save error:', e);
        res.status(500).json({ error: 'Sonuç kaydedilemedi.' });
    }
});

// GET Statistics
router.get('/stats/dashboard', authMiddleware, async (req, res) => {
    try {
        const userId = req.user.id;

        // Example summary stats
        const summaryRes = await query(`
            SELECT 
                COUNT(*) as total_answered,
                SUM(CASE WHEN is_correct THEN 1 ELSE 0 END) as total_correct
            FROM user_question_attempts
            WHERE user_id = $1
        `, [userId]);

        const total = parseInt(summaryRes.rows[0].total_answered) || 0;
        const correct = parseInt(summaryRes.rows[0].total_correct) || 0;
        const correctRate = total > 0 ? ((correct / total) * 100).toFixed(1) : 0;

        // Example trend stats (last 7 days)
        const trendRes = await query(`
            SELECT 
                DATE(created_at) as date,
                SUM(CASE WHEN is_correct THEN 1 ELSE 0 END) as correct,
                SUM(CASE WHEN NOT is_correct THEN 1 ELSE 0 END) as wrong
            FROM user_question_attempts
            WHERE user_id = $1 AND created_at >= CURRENT_DATE - INTERVAL '7 days'
            GROUP BY DATE(created_at)
            ORDER BY date ASC
        `, [userId]);

        res.json({
            totalAnswered: total,
            correctRate: parseFloat(correctRate),
            weeklyTrend: trendRes.rows,
            subjectHeatmap: [] // Implement join with questions/exams/courses later
        });

    } catch (e) {
        console.error('Stats error:', e);
        res.status(500).json({ error: 'İstatistikler oluşturulamadı.' });
    }
});

module.exports = router;
