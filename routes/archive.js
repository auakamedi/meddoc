
const express = require('express');
const { query } = require('../db-v2');
const { normalizeStoredQuestion } = require('../services/question-presentation');
const router = express.Router();
const origin = 'https://xn--akveuzaktan-m9a67g.com';
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const slug = value => String(value).toLocaleLowerCase('tr').replace(/ı/g,'i').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,75)||'arsiv';
const href = (kind, row) => '/arsiv/'+kind+'/'+slug(row.name)+'/'+row.id;
const route = run => async (req,res,next) => { try { await run(req,res); } catch(err) { next(err); } };
const course = ' FROM courses c JOIN departments d ON d.id=c.department_id JOIN universities u ON u.id=d.university_id';
const active = ' c.is_active AND d.is_active AND u.is_active';
const exam = ' FROM exams e JOIN courses c ON c.id=e.course_id JOIN departments d ON d.id=c.department_id JOIN universities u ON u.id=d.university_id';
const eligible = active+' AND e.is_active AND e.question_count>0';
const rows = async (sql,args) => (await query(sql,args)).rows;
const a = (path,text,button = false) => '<a'+(button ? ' class="card-button"' : '')+' href="'+escape(path)+'">'+escape(text)+'</a>';
const sample = (data) => {
    const seen = new Set(), result = [];
    for(const item of data){
        const key = String(item.question_text || '').replace(/\s+/g,' ').trim().toLocaleLowerCase('tr');
        const q = normalizeStoredQuestion(item);
        if(!key || seen.has(key) || q.correctIdx < 0 || q.options.length < 2 || q.media?.length) continue;
        seen.add(key);
        result.push({text:item.question_text, options:q.options, answer:q.options[q.correctIdx]});
        if(result.length === 5) break;
    }
    return result;
};
function page(res,{ title, desc, path, body, trail=[], questions=[], detail=false }) {
    const nodes = [];
    if(trail.length) nodes.push({'@type':'BreadcrumbList',itemListElement:trail.map(([name,link],i)=>({'@type':'ListItem',position:i+1,name,item:origin+link}))});
    if(questions.length) nodes.push({'@type':'Quiz',name:title,hasPart:questions.map(q=>({'@type':'Question',name:q.text,acceptedAnswer:{'@type':'Answer',text:q.answer}}))});
    const faq = detail ? {question:'Örnek soruları görmek için hesap gerekiyor mu?',answer:'Bu sayfada yayımlanan örnekler herkese açıktır. Sınavın tamamını çözmek için giriş yap.'} : null;
    if(faq) nodes.push({'@type':'FAQPage',mainEntity:[{'@type':'Question',name:faq.question,acceptedAnswer:{'@type':'Answer',text:faq.answer}}]});
    const preview = questions.length ? '<h2>Örnek sorular ve cevapları</h2>'+questions.map(q=>'<article><h3>'+escape(q.text)+'</h3><ol type="A">'+q.options.map(o=>'<li>'+escape(o)+'</li>').join('')+'</ol><details><summary class="archive-answer">Cevabı göster</summary><p>'+escape(q.answer)+'</p></details></article>').join('') : '';
    const meta = '<title>'+escape(title)+' | Açık ve Uzaktan Akademi</title><meta name="description" content="'+escape(desc)+'"><link rel="canonical" href="'+origin+escape(path)+'">';
    const search = detail && questions.length<3 ? '<meta name="robots" content="noindex,follow">' : '';
    res.set('Cache-Control','public, max-age=60, s-maxage=300').send('<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+meta+search+
       '<meta property="og:image" content="'+origin+'/icons/icon-512x512.png"><link rel="stylesheet" href="/css/archive.css"><link rel="stylesheet" href="/css/action-cards.v1.css"><script type="application/ld+json">'+JSON.stringify({'@context':'https://schema.org','@graph':nodes}).replace(/</g,'\\u003c')+'</script></head>'+
       '<body><header>'+a('/','Açık ve Uzaktan Akademi')+' · '+a('/arsiv','Ders arşivi')+'</header><main><h1>'+escape(title)+'</h1><p>'+escape(desc)+'</p>' +body+preview+(faq?'<h2>Sık sorulan soru</h2><details><summary class="archive-answer">'+escape(faq.question)+'</summary><p>'+escape(faq.answer)+'</p></details>':'')+
       (detail?'<p>'+a('/login.html','Tüm soruları çözmek için giriş yap',true)+' · '+a('/register.html','Ücretsiz kayıt ol',true)+'</p>':'')+'</main></body></html>');
}
router.get('/arsiv',route(async(req,res)=>{
    const n=Math.max(1,Math.min(10000,parseInt(req.query.sayfa,10)||1));
    const data=await rows('SELECT c.id,c.name,u.name AS university,d.name AS department'+course+' WHERE '+active+
        ' AND EXISTS(SELECT 1 FROM exams e WHERE e.course_id=c.id AND e.is_active AND e.question_count>0) ORDER BY u.name,d.name,c.name,c.id LIMIT 101 OFFSET $1',[(n-1)*100]);
    if(n>1&&!data.length)return res.sendStatus(404);
    page(res,{title:'Açıköğretim Çıkmış Soru Arşivi'+(n>1?' — Sayfa '+n:''),desc:'Üniversite ve bölüme göre dersleri, geçmiş sınavları ve örnek soruları incele.',path:n>1?'/arsiv?sayfa='+n:'/arsiv',
        body:'<ul>'+data.slice(0,100).map(x=>'<li>'+a(href('ders',x),x.name)+' · '+escape(x.university)+' · '+escape(x.department)+'</li>').join('')+'</ul>'+
        (n>1?a('/arsiv?sayfa='+(n-1),'Önceki')+' ':'')+(data.length>100?a('/arsiv?sayfa='+(n+1),'Sonraki'):'')});
}));
const fields='q.question_text,q.option_a,q.option_b,q.option_c,q.option_d,q.option_e,q.correct_option,q.admin_answer_corrected_at,q.source_content';
router.get('/arsiv/:kind/:slug/:id',route(async(req,res)=>{
    const {kind,id}=req.params;
    if(!['ders','sinav'].includes(kind)||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))return res.sendStatus(404);
    const isCourse=kind==='ders';
    const details=isCourse ? await rows('SELECT c.id,c.name,u.name AS university,d.name AS department'+course+' WHERE '+active+' AND c.id=$1',[id]) :
        await rows('SELECT e.id,e.title AS name,e.exam_type,e.exam_year_label AS year,e.question_count,c.id AS course_id,c.name AS course,u.name AS university,d.name AS department'+exam+' WHERE '+eligible+' AND e.id=$1',[id]);
    const x=details[0];
    if(!x)return res.sendStatus(404);
    const path=href(kind,x);
    if(req.path!==path)return res.redirect(301,path);
    const exams=isCourse?await rows('SELECT e.id,e.title AS name,e.exam_year_label AS year,e.exam_type,e.question_count FROM exams e WHERE e.course_id=$1 AND e.is_active AND e.question_count>0 ORDER BY e.exam_year_start DESC NULLS LAST,e.title,e.id',[id]):[];
    const qs=sample(await rows('SELECT '+fields+' FROM questions q JOIN exams e ON e.id=q.exam_id WHERE e.is_active AND '+(isCourse?'e.course_id':'e.id')+'=$1 AND q.correct_option IS NOT NULL ORDER BY e.exam_year_start DESC NULLS LAST,e.id,q.question_no NULLS LAST,q.id LIMIT 35',[id]));
    const title=isCourse?x.university+' '+x.name+' Çıkmış Sorular ve Cevapları':x.university+' '+x.course+' — '+x.name;
    const desc=isCourse?x.department+' bölümündeki '+x.name+' dersi için arşivde '+exams.length+' sınav bulunuyor. Yıla ve türe göre sınav seç, örnek soruları çöz ve cevaplarını kontrol et.':
        [x.department,x.year,x.exam_type].filter(Boolean).join(' · ')+'. Bu sınavın arşivinde '+x.question_count+' soru bulunuyor.';
    const trail=[['Ders arşivi','/arsiv']];
    const parent=isCourse?null:href('ders',{id:x.course_id,name:x.course});
    if(parent)trail.push([x.course,parent]);
    trail.push([x.name,path]);
    page(res,{title,desc,path,detail:true,trail,questions:qs,
        body:isCourse?'<h2>Geçmiş sınavlar</h2><ul>'+exams.map(e=>'<li>'+a(href('sinav',e),e.name)+' · '+escape(e.year)+' · '+escape(e.exam_type)+' · '+escape(e.question_count)+' soru</li>').join('')+'</ul>':'<p>'+a(parent,x.course+' sınavlarının tümü')+'</p>'});
}));
router.get(['/sitemap.xml','/sitemap-arsiv-:part.xml'],route(async(req,res)=>{
    const part=req.params.part;
    const wrap=(tag,body)=>'<?xml version="1.0" encoding="UTF-8"?><'+tag+' xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+body+'</'+tag+'>';
    const item=(tag,url)=>'<'+tag+'><loc>'+origin+escape(url)+'</loc></'+tag+'>';
    const fixed=['/','/arsiv','/gecme-notu','/about.html'];
    const size=5000;
    const courseWhere=' WHERE '+active+' AND EXISTS(SELECT 1 FROM exams e WHERE e.course_id=c.id AND e.is_active AND e.question_count>=3)';
    const examWhere=' WHERE '+eligible+' AND e.question_count>=3';
    res.type('application/xml').set('Cache-Control','public, max-age=300');
    if(part==='genel')return res.send(wrap('urlset',fixed.map(p=>item('url',p)).join('')));
    if(!part){
        const data=await Promise.all([rows('SELECT count(*)::int AS n'+course+courseWhere),rows('SELECT count(*)::int AS n'+exam+examWhere)]);
        const links=['/sitemap-arsiv-genel.xml'];
        ['ders','sinav'].forEach((kind,i)=>{for(let p=0;p<Math.ceil(data[i][0].n/size);p++)links.push('/sitemap-arsiv-'+kind+'-'+p+'.xml')});
        return res.send(wrap('sitemapindex',links.map(x=>item('sitemap',x)).join('')));
    }
    if(!/^(ders|sinav)-\d{1,5}$/.test(part))return res.sendStatus(404);
    const [kind,idx]=part.split('-');
    const data=kind==='ders'?await rows('SELECT c.id,c.name'+course+courseWhere+' ORDER BY c.id LIMIT $1 OFFSET $2',[size,idx*size]):
        await rows('SELECT e.id,e.title AS name'+exam+examWhere+' ORDER BY e.id LIMIT $1 OFFSET $2',[size,idx*size]);
    return res.send(wrap('urlset',data.map(x=>item('url',href(kind,x))).join('')));
}));
module.exports=router;
