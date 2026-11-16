const {parseSourceQuestions}=require('./source-questions');
const {hashText}=require('./lolonolo-crawler');
const {PARSER_VERSION}=require('./source-evidence');
async function reparseStoredQuestions(query,{apply=false}={}) {
    let after='00000000-0000-0000-0000-000000000000';
    const report={apply,examined:0,updated:0,ambiguous_source:0,choices_changed:0,answer_changed:0,newly_ungraded:0,newly_answered:0};
    const touched=new Set();
    while(true){
        const rows=(await query("SELECT * FROM questions WHERE id>$1 AND source_content->>'html' IS NOT NULL ORDER BY id LIMIT 100",[after])).rows;
        if(!rows.length)break;
        for(const row of rows){
            after=row.id;report.examined++;
            if (row.admin_answer_corrected_at) continue;
            const parsed=parseSourceQuestions(row.source_content.html, row.source_content.source_page);
            if(parsed.length!==1){report.ambiguous_source++;continue;}
            const q=parsed[0];q.question_no=row.question_no;
            if(['a','b','c','d','e'].some(k=>(row['option_'+k]||null)!==(q['option_'+k]||null)))report.choices_changed++;
            if(q.correct_option!==row.correct_option){report.answer_changed++;if(q.correct_option==null)report.newly_ungraded++;if(row.correct_option==null&&q.correct_option)report.newly_answered++;}
            if(apply && (row.source_content.parser_version!==PARSER_VERSION || JSON.stringify(row.source_content.choices)!==JSON.stringify(q.source_content.choices) || row.correct_option!==q.correct_option)){
                const content={...row.source_content,...q.source_content,evidence_origin:'stored_question_html',reparsed_at:new Date().toISOString()};
                if(q.correct_option!==row.correct_option)content.previous_correct_option=row.correct_option;
                await query(`UPDATE questions SET question_text=$2,options=$3::jsonb,option_a=$4,option_b=$5,option_c=$6,option_d=$7,option_e=$8,correct_option=$9,source_content=$10::jsonb,source_hash=$11,updated_at=NOW() WHERE id=$1`,
                    [row.id,q.question_text,JSON.stringify(q.source_content.choices.map(c=>c.text)),q.option_a,q.option_b,q.option_c,q.option_d,q.option_e,q.correct_option,JSON.stringify(content),hashText(JSON.stringify(q))]);
                touched.add(row.exam_id);report.updated++;
            }
        }
    }
    if(apply&&touched.size)await query('UPDATE exams SET updated_at=NOW() WHERE id=ANY($1::uuid[])',[[...touched]]);
    return report;
}
module.exports={reparseStoredQuestions};
