async function buildQualityReport(query, { overview = false } = {}) {
    const [questions,exams,coverage,issues,documents,latest] = await Promise.all([
        overview ? query(`SELECT COUNT(*)::int total, COUNT(*) FILTER (WHERE correct_option IS NULL)::int ungraded FROM questions`) :
        query(`SELECT COUNT(*)::int total,COUNT(*) FILTER(WHERE correct_option IS NULL)::int ungraded,
            COUNT(*) FILTER(WHERE option_a IS NULL OR option_b IS NULL OR option_c IS NULL OR option_d IS NULL)::int missing_choices,
            COUNT(*) FILTER(WHERE source_content->>'html' IS NOT NULL OR EXISTS(SELECT 1 FROM scrape_documents doc WHERE doc.content_hash=questions.source_content->>'document_hash'))::int source_recorded,
            COUNT(*) FILTER(WHERE COALESCE(source_content->>'retained_from_previous_source','false')='true')::int retained,
            COUNT(*) FILTER(WHERE LENGTH(TRIM(question_text))<8)::int short_text FROM questions`),
        query(`SELECT COUNT(*)::int total,COUNT(*) FILTER(WHERE actual=0)::int empty,
            COUNT(*) FILTER(WHERE actual<>question_count)::int count_mismatches,
            COUNT(*) FILTER(WHERE min_no<>1 OR max_no<>actual)::int numbering_gaps
            FROM (SELECT e.id,e.question_count,COUNT(q.id)::int actual,MIN(q.question_no) min_no,MAX(q.question_no) max_no FROM exams e LEFT JOIN questions q ON q.exam_id=e.id GROUP BY e.id) e`),
        query(`SELECT u.key,u.name,COUNT(DISTINCT d.id)::int departments,COUNT(DISTINCT d.id) FILTER(WHERE c.id IS NOT NULL)::int departments_with_courses,
            COUNT(DISTINCT c.id)::int courses,COUNT(DISTINCT e.id)::int exams,COALESCE(SUM(e.question_count),0)::int questions
            FROM universities u LEFT JOIN departments d ON d.university_id=u.id LEFT JOIN courses c ON c.department_id=d.id LEFT JOIN exams e ON e.course_id=c.id GROUP BY u.id ORDER BY u.name`),
        overview ? { rows: [] } : query(`SELECT i.issue_code,COUNT(*)::int historical,COUNT(DISTINCT i.source_url)::int sources,
            COUNT(*) FILTER(WHERE i.resolved_at IS NOT NULL)::int resolved,
            COUNT(*) FILTER(WHERE i.resolved_at IS NULL AND t.status IN ('pending','running','failed','unavailable'))::int open
            FROM scrape_issues i LEFT JOIN scrape_tasks t ON t.id=i.task_id GROUP BY i.issue_code ORDER BY COUNT(*) DESC`),
        query(`SELECT COUNT(*)::int checked,COUNT(*) FILTER(WHERE content_hash IS NOT NULL)::int archived,COUNT(*) FILTER(WHERE last_error IS NOT NULL)::int access_errors FROM scrape_documents`),
        query('SELECT id,status,error_message,summary FROM scrape_runs ORDER BY started_at DESC LIMIT 1')
    ]);
    const q=questions.rows[0];
    if (!overview) q.without_source_record=q.total-q.source_recorded;
    return {generated_at:new Date().toISOString(),questions:q,exams:exams.rows[0],coverage:coverage.rows,issues:issues.rows,documents:documents.rows[0],run:latest.rows[0]||null};
}
module.exports={buildQualityReport};
