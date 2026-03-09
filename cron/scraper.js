async function runScraper() {
    throw new Error('Eski scraper sistemi kaldirildi.');
}

function startCronJob() {
    console.log('Scraper cron devre disi. Yeni sistem bekleniyor.');
}

module.exports = { runScraper, startCronJob };
