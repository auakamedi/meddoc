const fs = require('fs');
const path = require('path');

// Check what's actually exported from pdfjs-dist
const pkgPath = path.join(__dirname, 'node_modules', 'pdfjs-dist', 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
console.log('Version:', pkg.version);
console.log('Main:', pkg.main);
console.log('Exports:', JSON.stringify(pkg.exports, null, 2));

// List files in the build dir
const buildDir = path.join(__dirname, 'node_modules', 'pdfjs-dist', 'build');
if (fs.existsSync(buildDir)) {
    console.log('\nbuild/ contents:', fs.readdirSync(buildDir));
}
const legacyDir = path.join(__dirname, 'node_modules', 'pdfjs-dist', 'legacy');
if (fs.existsSync(legacyDir)) {
    console.log('legacy/ contents:', fs.readdirSync(legacyDir));
}
