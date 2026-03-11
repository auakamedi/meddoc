const fs = require('fs');
let c = fs.readFileSync('server-v2.js', 'utf8');

const oldCacheConfig = `const cacheControlConfig = {
    maxAge: '1d', // Cache for 1 day
    setHeaders: (res, path) => {
        if (express.static.mime.lookup(path) === 'text/html') {
            res.setHeader('Cache-Control', 'public, max-age=0');
        } else {
            res.setHeader('Cache-Control', 'public, max-age=31536000'); // 1 year for static assets
        }
    }
};`;

// Let's replace whatever the cacheControlConfig is with a safer version
// Or we can just use regex to replace the cacheControlConfig block
// Because the content was previously `res.setHeader('Cache-Control', 'public, max-age=31536000'); // 1 year for static assets`

// A more targeted replacement:
c = c.replace(/res\.setHeader\('Cache-Control', 'public, max-age=31536000'\); \/\/ 1 year for static assets/g, 
`if (express.static.mime.lookup(path) === 'text/html') { res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate'); } else { res.setHeader('Cache-Control', 'public, max-age=31536000'); }`);

fs.writeFileSync('server-v2.js', c);
console.log('Cache rules updated.');
