const fs = require('fs');
const path = require('path');

const PDF_SOURCES = [
  {
    key: 'AUZEF',
    name: 'Istanbul Universitesi AUZEF',
    slug: 'auzef',
    file: process.env.AUZEF_PDF || 'C:/Users/Hp/Downloads/auzef_bolum_listesi.pdf',
  },
  {
    key: 'ANADOLU_AOF',
    name: 'Anadolu Universitesi AOF',
    slug: 'anadolu-aof',
    file: process.env.ANADOLU_AOF_PDF || 'C:/Users/Hp/Downloads/anadolu_aof_bolum_listesi.pdf',
  },
  {
    key: 'ATATURK_AOF',
    name: 'Ataturk Universitesi AOF',
    slug: 'ataturk-aof',
    file: process.env.ATATURK_AOF_PDF || 'C:/Users/Hp/Downloads/ataturk_aof_bolum_listesi.pdf',
  },
];

function normalizeText(value = '') {
  return String(value)
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function buildNameFromUrl(url, slug) {
  const lastPart = url.replace(/\/$/, '').split('/').pop() || '';
  return normalizeText(
    lastPart
      .replace(new RegExp(`^${slug}-`, 'i'), '')
      .replace(/^aof-/, '')
      .replace(/^ata-aof-/, '')
      .replace(/^auzef-/, '')
  );
}

function extractUrlsFromPdf(pdfPath) {
  const content = fs.readFileSync(pdfPath);
  const matches = content.toString('latin1').match(/https?:\/\/[^\s<>()\[\]{}]+/g) || [];
  return [...new Set(matches)];
}

function main() {
  const result = {};

  for (const source of PDF_SOURCES) {
    const urls = extractUrlsFromPdf(source.file).filter((url) => url.includes(`/${source.slug}/`) && url !== `https://lolonolo.com/${source.slug}/`);
    result[source.key] = {
      name: source.name,
      slug: source.slug,
      departments: urls.map((url) => ({
        name: buildNameFromUrl(url, source.slug),
        url,
      })),
    };
  }

  const outputPath = path.join(__dirname, '..', 'scraper', 'department-seeds.generated.json');
  fs.writeFileSync(outputPath, JSON.stringify(result, null, 2));
  console.log(`Generated ${outputPath}`);
}

main();
