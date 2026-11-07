const {slugify}=require('./normalize');
const {sourceUrl,normalizeCourseStem}=require('./live-discovery');
function courseIdentity(value){return normalizeCourseStem(slugify(value).replace(/^(?:ata-aof-|anadolu-aof-|aof-|ankuzef-|auzef-)/,'').replace(/^[a-z]{2,10}\d{3,6}[a-z]?-/,''));}
function findCourseCandidate(name,root,urls){const key=courseIdentity(name);const matches=[...new Set(urls.map(u=>sourceUrl(u)).filter(Boolean))].filter(url=>url.startsWith(root)&&new URL(url).pathname.split('/').filter(Boolean).length===2&&courseIdentity(new URL(url).pathname.split('/').filter(Boolean).at(-1))===key);return matches.length===1?matches[0]:null;}
function courseTitleMatches(name,title){return !!courseIdentity(name)&&courseIdentity(name)===courseIdentity(title);}
module.exports={courseIdentity,findCourseCandidate,courseTitleMatches};
