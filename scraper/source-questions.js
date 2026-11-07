const cheerio = require('cheerio');
const {hashText,inferCorrectOption}=require('./lolonolo-crawler');
function parseSourceQuestions(html) {
 const $=cheerio.load(html); const questions=[]; const used=new Set();
 $('.hdq_question').each((index,node)=>{
  const q=$(node), heading=q.find('.hdq_question_heading').first();
  const rawHeading=heading.text().replace(/\s+/g,' ').trim();
  const match=rawHeading.match(/^(?:Soru\s*)?#?\s*(\d+)[.)-]\s*([\s\S]*)$/iu);
  let number=match?Number(match[1]):index+1; while(used.has(number))number++; used.add(number);
  const optionMap={}, marked=[], duplicateLetters=[]; const media=[];
  q.find('.hdq_label_answer').each((i,n)=>{
   const label=$(n), input=label.find('input').first();
   const text=(input.attr('title')||label.find('.hdq_aria_label').text()||label.text()).replace(/\s+/g,' ').trim();
   const m=text.match(/^([A-E])[).:-]\s*([\s\S]*)$/iu); const letter=m?m[1].toUpperCase():'ABCDE'[i];
   if(!letter)return;
   if(Object.hasOwn(optionMap,letter))duplicateLetters.push(letter);
   optionMap[letter]=(m?m[2]:text)||null;
   if(input.attr('value')==='1')marked.push(letter);
  });
  const after=q.find('.hdq_question_after_text').text();
  const answer=after.match(/(?:Doğru Cevap|Dogru Cevap|Cevap)\s*[:：-]\s*([^\n]+)/iu);
  const explicit=answer?inferCorrectOption(optionMap,answer[1].trim()):null;
  let correct=marked.length===1?marked[0]:marked.length===0?explicit:null;
  if((answer&&!explicit)||(explicit&&correct&&explicit!==correct)||duplicateLetters.length)correct=null;
  q.find('img').each((_,n)=>{const img=$(n);let url;try{url=new URL(img.attr('data-src')||img.attr('src')||'','https://lolonolo.com/');}catch{return;}if(url.protocol!=='https:')return;const label=img.closest('.hdq_label_answer');const i=q.find('.hdq_label_answer').toArray().indexOf(label[0]);const m=(label.find('input').attr('title')||label.text()).match(/^([A-E])[).:-]/iu);media.push({url:url.href,alt:img.attr('alt')||'',option:label.length?(m?m[1].toUpperCase():'ABCDE'[i]):null});});
  for(const item of media){if(item.option && !optionMap[item.option])optionMap[item.option]=item.alt || 'Görsel seçenek';}
  if(correct && !optionMap[correct])correct=null;
  const clone=q.clone();clone.find('.hdq_label_answer,.hdq_question_after_text,script,style,input').remove();
  const text=(match?match[2]:rawHeading)||clone.text().replace(/\s+/g,' ').trim();
  const payload={question_no:number,question_text:text,option_a:optionMap.A||null,option_b:optionMap.B||null,option_c:optionMap.C||null,option_d:optionMap.D||null,option_e:optionMap.E||null,correct_option:correct,source_content:{html:$.html(node),media,original_number:match?Number(match[1]):null,answer_text:answer?.[1]||null}};
  payload.source_hash=hashText(JSON.stringify(payload));questions.push(payload);
 });return questions;
}
module.exports={parseSourceQuestions};
