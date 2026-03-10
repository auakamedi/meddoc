import { readFileSync } from 'fs';
import { getDocument } from './node_modules/pdfjs-dist/legacy/build/pdf.mjs';

async function extractPDF(filePath, label) {
    const data = new Uint8Array(readFileSync(filePath));
    const doc = await getDocument({ data }).promise;
    const allLines = [];

    for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const content = await page.getTextContent();

        // Group items by Y position to reconstruct lines
        const lineMap = new Map();
        for (const item of content.items) {
            const y = Math.round(item.transform[5]);
            if (!lineMap.has(y)) lineMap.set(y, []);
            lineMap.get(y).push({ x: item.transform[4], str: item.str });
        }

        // Sort by Y desc (top to bottom), then X asc
        const sortedYs = [...lineMap.keys()].sort((a, b) => b - a);
        for (const y of sortedYs) {
            const items = lineMap.get(y).sort((a, b) => a.x - b.x);
            const line = items.map(i => i.str).join(' ').trim();
            if (line) allLines.push(line);
        }
    }

    console.log(`\n=== ${label} (${doc.numPages} pages) ===`);
    console.log(allLines.join('\n'));
    console.log(`=== END ${label} ===\n`);
}

(async () => {
    await extractPDF('C:/Users/Hp/Downloads/auzef_bolum_listesi.pdf', 'AUZEF');
    await extractPDF('C:/Users/Hp/Downloads/anadolu_aof_bolum_listesi.pdf', 'ANADOLU AOF');
    await extractPDF('C:/Users/Hp/Downloads/ataturk_aof_bolum_listesi.pdf', 'ATATÜRK AOF');
})();
