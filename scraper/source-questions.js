const cheerio = require('cheerio');
const { hashText, inferCorrectOption } = require('./lolonolo-crawler');
const { contentRoot } = require('./live-discovery');
const { PARSER_VERSION } = require('./source-evidence');
function parseSourceQuestions(html) {
    const $ = cheerio.load(html);
    const questions = [], used = new Set(), sourceIds = new Map();
    contentRoot($).find('.hdq_question').each((index,node) => {
        const q = $(node), heading = q.find('.hdq_question_heading').first();
        const rawHeading = heading.text().replace(/\s+/g,' ').trim();
        const match = rawHeading.match(/^(?:Soru\s*)?#?\s*(\d+)[.)-]\s*([\s\S]*)$/iu);
        let number = match ? Number(match[1]) : index+1;
        while (used.has(number)) number++;
        used.add(number);
        const choices = [], media = [], issues = [];
        const sourceId = q.attr('data-id') || q.attr('id') || null;
        const occurrence = (sourceIds.get(sourceId) || 0)+1;
        if (sourceId) sourceIds.set(sourceId,occurrence);
        q.find('.hdq_label_answer').each((i,n) => {
            const label = $(n), input = label.find('input').first();
            const raw = (input.attr('title') || label.find('.hdq_aria_label').text() || label.text()).replace(/\s+/g,' ').trim();
            const parsed = raw.match(/^([A-Z])[).:-]\s*([\s\S]*)$/iu);
            const letter = parsed ? parsed[1].toUpperCase() : null;
            const text = parsed ? parsed[2] : raw;
            choices.push({label:letter,text,marked:input.attr('value')==='1',source_index:i});
        });
        const optionMap = {}, counts = {};
        for (const choice of choices) {
            if (choice.label) { counts[choice.label]=(counts[choice.label]||0)+1; if (/^[A-E]$/.test(choice.label)) optionMap[choice.label]=choice.text || null; }
        }
        const after = q.find('.hdq_question_after_text').text();
        const answer = after.match(/(?:Doğru Cevap|Dogru Cevap|Cevap)\s*[:：-]\s*([^\n]+)/iu);
        const explicit = answer ? inferCorrectOption(optionMap,answer[1].trim()) : null;
        const marked = choices.filter(choice=>choice.marked);
        let correct = marked.length===1 ? marked[0].label : marked.length===0 ? explicit : null;
        if (marked.length>1 || (answer&&!explicit) || (explicit&&correct&&explicit!==correct) || Object.values(counts).some(n=>n>1)) { correct=null; issues.push('AMBIGUOUS_ANSWER'); }
        if (!correct || !/^[A-E]$/.test(correct)) correct=null;
        q.find('img').each((_,n) => {
            const img=$(n); let url;
            try { url=new URL(img.attr('data-src') || img.attr('src') || '', 'https://lolonolo.com/'); } catch { return; }
            if (url.protocol!=='https:' || url.username || url.password) return;
            const label=img.closest('.hdq_label_answer');
            const choiceIndex=q.find('.hdq_label_answer').toArray().indexOf(label[0]);
            media.push({url:url.href,alt:img.attr('alt')||'',option:choiceIndex>=0?choices[choiceIndex]?.label:null,choice_index:choiceIndex>=0?choiceIndex:null});
        });
        // Compatibility columns remain A-E. The lossless choice list is authoritative.
        for (const item of media) if(item.option && !optionMap[item.option]) optionMap[item.option]=item.alt || 'Görsel seçenek';
        if (correct && !optionMap[correct]) correct=null;
        const selected=choices.findIndex(c=>c.label===correct);
        const identity=index=>choices[index].text.trim().toLocaleLowerCase('tr-TR')+'|'+JSON.stringify(media.filter(m=>m.choice_index===index).map(m=>m.url).sort());
        if(selected>=0 && choices.some((c,i)=>i!==selected&&identity(i)===identity(selected))){correct=null;issues.push('AMBIGUOUS_ANSWER');}
        if (!correct) issues.push('ANSWER_UNKNOWN');
        if (choices.length>5) issues.push('SOURCE_EXTRA_CHOICES');
        if (choices.some(c=>!c.label)) issues.push('SOURCE_UNLABELED_CHOICE');
        if(q.find('svg,math,video,audio,iframe,canvas').length)issues.push('RICH_CONTENT_SOURCE_ONLY');
        if (choices.length<2 || choices.some(c=>!c.text && !media.some(m=>m.choice_index===c.source_index))) issues.push('SOURCE_CHOICES_INCOMPLETE');
        if (!match || number!==Number(match[1])) issues.push('SOURCE_NUMBER_NORMALIZED');
        const clone=q.clone(); clone.find('.hdq_label_answer,.hdq_question_after_text,script,style,input').remove();
        const text=(match?match[2]:rawHeading)||clone.text().replace(/\s+/g,' ').trim();
        if (!text && !media.length) issues.push('SOURCE_TEXT_EMPTY');
        const payload={question_no:number,question_text:text,option_a:optionMap.A||null,option_b:optionMap.B||null,option_c:optionMap.C||null,option_d:optionMap.D||null,option_e:optionMap.E||null,correct_option:correct,
            source_content:{html:$.html(node),choices,media,original_number:match?Number(match[1]):null,source_question_id:sourceId?String(sourceId)+(occurrence>1?'#'+occurrence:''):null,answer_text:answer?.[1]||null,quality_issues:[...new Set(issues)],parser_version:PARSER_VERSION}};
        payload.source_hash=hashText(JSON.stringify(payload)); questions.push(payload);
    });
    return questions;
}
module.exports={parseSourceQuestions};
