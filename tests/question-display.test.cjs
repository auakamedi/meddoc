const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const Module=require('node:module');const jwt=require('jsonwebtoken');
function load(question){const filename=path.resolve(__dirname,'../routes/v2/compat.js');const m=new Module(filename,module);m.filename=filename;m.paths=Module._nodeModulePaths(path.dirname(filename));const original=m.require.bind(m);let writes=0;m.require=id=>id==='../../db-v2'?{query:async sql=>{if(sql.includes('FROM questions')&&sql.includes('WHERE q.id'))return {rows:[question]};writes++;throw Error('Unexpected write');}}:id==='../../config'?{config:{jwtSecret:'fixture-secret'}}:id.startsWith('../../services/') && !['../../services/question-presentation','../../services/question-media','../../services/question-blocks'].includes(id)?{}:original(id);m._compile(fs.readFileSync(filename,'utf8')+'\nmodule.exports.formatQuestionForClient=formatQuestionForClient;',filename);return {router:m.exports,writes:()=>writes};}
test('questions without an answer or choices remain visible',()=>{const {router}=load({});const result=router.formatQuestionForClient({id:'q',question_text:'Source question',correct_option:null,source_content:{media:[{url:'https://lolonolo.com/question.png'}]}});assert(result);assert.equal(result.answer_known,false);assert.equal(result.options.length,0);assert.equal(result.source_media.length,1);});
test('missing letters preserve source labels without exposing the answer key',()=>{const {router}=load({});const result=router.formatQuestionForClient({option_b:'B choice',option_e:'E choice',correct_option:'E'});assert.deepEqual(result.option_labels,['B','E']);assert.equal(result.answer_known,true);assert.equal(result.correct_idx,undefined);});
test('stored question markup recovers lazy charts and keeps picture options in place', () => {
    const { getQuestionMedia } = require('../services/question-media');
    const media = getQuestionMedia({
        source_page: 'https://lolonolo.com/auzef/test/',
        html: '<div class="hdq_question"><img data-lazy-src="../graph.png" src="/placeholder.gif"><label class="hdq_label_answer"><picture><source srcset="/small.webp 320w, /large.webp 640w"><img src="/placeholder.gif"></picture></label><svg viewBox="0 0 4 4"><rect width="4" height="4"/></svg></div>',
        choices: [{ label: 'A' }],
        media: [{ url: 'https://lolonolo.com/placeholder.gif' }]
    });
    assert.deepEqual(media.slice(0, 2).map(({ url, choice_index }) => [url, choice_index]),
        [['https://lolonolo.com/auzef/graph.png', null], ['https://lolonolo.com/large.webp', 0]]);
    assert.match(media[2].url, /^data:image\/svg\+xml;base64,/);
});
test('unknown answers never produce a wrong-answer record',async()=>{const {router,writes}=load({id:'q',question_text:'Source question',option_a:'Choice',option_b:'Other',correct_option:null});const handler=router.stack.find(s=>s.route?.path==='/quiz/answer'&&s.route.methods.post).route.stack[0].handle;let response;await handler({headers:{authorization:'Bearer '+jwt.sign({id:'fixture'},'fixture-secret')},body:{question_id:'q',selected_idx:0}},{json:r=>{response=r},status:()=>{throw Error('Unexpected failure')}});assert.equal(response.scored,false);assert.equal(response.correct,null);assert.equal(writes(),0);});
test('source choice arrays preserve duplicates and extras for display',()=>{
 const {router}=load({});const result=router.formatQuestionForClient({correct_option:null,source_content:{choices:[{label:'A',text:'One'},{label:'A',text:'Other'},{label:'F',text:'Extra'}]}});
 assert.deepEqual(result.options,['One','Other','Extra']);assert.deepEqual(result.option_labels,['A','A','F']);assert.equal(result.answer_known,false);
});
test('retained historical questions do not enter current-source grading',()=>{
 const {router}=load({});const result=router.formatQuestionForClient({option_a:'One',option_b:'Other',correct_option:'A',source_content:{retained_from_previous_source:true}});assert.equal(result.answer_known,false);
});
test('identical correct answer choices are ungraded while distinct images remain distinct',()=>{
 const {normalizeStoredQuestion}=require('../services/question-presentation');
 assert.equal(normalizeStoredQuestion({option_a:'Same',option_b:'Same',correct_option:'A'}).answerKnown,false);
 const q={correct_option:'A',source_content:{choices:[{label:'A',text:''},{label:'B',text:''}],media:[{url:'https://lolonolo.com/a.png',choice_index:0},{url:'https://lolonolo.com/b.png',choice_index:1}]}};
 assert.equal(normalizeStoredQuestion(q).answerKnown,true);
});
