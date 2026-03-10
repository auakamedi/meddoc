const { runManagedScraper } = require('../scraper/managed-runner');

const PROGRESS_PREFIX = '__SCRAPER_PROGRESS__';
const SUMMARY_PREFIX = '__SCRAPER_SUMMARY__';
let stopRequested = false;

process.on('SIGTERM', () => {
  stopRequested = true;
});

process.on('SIGINT', () => {
  stopRequested = true;
});

runManagedScraper({
  forceFull: String(process.env.SCRAPER_FORCE_FULL || '').trim() === '1',
  shouldStop: () => stopRequested,
  logger: (message) => {
    console.log(message);
  },
  onProgress: (payload) => {
    if (String(process.env.SCRAPER_PROGRESS || '').trim() === '1') {
      console.log(`${PROGRESS_PREFIX}${JSON.stringify(payload)}`);
    }
  },
})
  .then((summary) => {
    if (String(process.env.SCRAPER_PROGRESS || '').trim() === '1') {
      console.log(`${SUMMARY_PREFIX}${JSON.stringify(summary)}`);
    } else {
      console.log(JSON.stringify(summary, null, 2));
    }
    process.exit(0);
  })
  .catch((error) => {
    if (error?.code === 'STOP_REQUESTED') {
      if (String(process.env.SCRAPER_PROGRESS || '').trim() === '1') {
        console.log(`${SUMMARY_PREFIX}${JSON.stringify({ stopped: true })}`);
      }
      process.exit(0);
      return;
    }

    console.error(error);
    process.exit(1);
  });
