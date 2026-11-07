const {query,closePool}=require('../db-v2');
const {buildQualityReport}=require('../scraper/quality-report');
buildQualityReport(query).then(report=>console.log(JSON.stringify(report,null,2))).catch(error=>{console.error(error.message);process.exitCode=1}).finally(()=>closePool());
