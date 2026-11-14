function normalizeStoredQuestion(row) {
    const keys=['A','B','C','D','E'];
    const raw = row.source_content?.choices;
    const choices = Array.isArray(raw) ? raw.map((choice,index)=>({label:choice.label||null,text:String(choice.text||''),index}))
        : keys.filter(key=>row['option_'+key.toLowerCase()]!=null && String(row['option_'+key.toLowerCase()]).trim()).map((key,index)=>({label:key,text:String(row['option_'+key.toLowerCase()]),index}));
    const media = Array.isArray(row.source_content?.media) ? row.source_content.media : [];
    const labels=choices.map((c,i)=>c.label || String(i+1));
    const matches=choices.filter(c=>c.label===row.correct_option);
    const correctIdx=row.correct_option && matches.length===1 ? choices.indexOf(matches[0]) : -1;
    const choiceIdentity=index=>choices[index].text.trim().toLocaleLowerCase('tr-TR')+'|'+JSON.stringify(media.filter(m=>m.choice_index!=null?m.choice_index===index:m.option===choices[index].label).map(m=>m.url).sort());
    const duplicateAnswer=correctIdx>=0 && choices.some((c,i)=>i!==correctIdx && choiceIdentity(i)===choiceIdentity(correctIdx));
    const answerKnown=!duplicateAnswer && !row.source_content?.quality_issues?.includes('RICH_CONTENT_SOURCE_ONLY') && !row.source_content?.retained_from_previous_source && correctIdx>=0 && choices.length>=2 && (row.admin_answer_corrected_at || !row.source_content?.quality_issues?.includes('AMBIGUOUS_ANSWER'));
    return {options:choices.map(c=>c.text),labels,correctIdx:answerKnown?correctIdx:-1,correctLetter:answerKnown?row.correct_option:null,answerKnown:Boolean(answerKnown),media};
}
module.exports={normalizeStoredQuestion};
