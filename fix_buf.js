const fs = require('fs');

let content = fs.readFileSync('c:\\\\Users\\\\Hp\\\\Desktop\\\\meddoc\\\\public\\\\index.html');

// Helper to replace Buffer sequences
function replaceBuf(haystack, needleUtf8, replaceUtf8) {
    const n = Buffer.from(needleUtf8);
    const r = Buffer.from(replaceUtf8);
    let res = haystack;
    while (true) {
        const idx = res.indexOf(n);
        if (idx === -1) break;
        const before = res.slice(0, idx);
        const after = res.slice(idx + n.length);
        res = Buffer.concat([before, r, after]);
    }
    return res;
}

content = replaceBuf(content, "ğŸŽ“", "🎓");
content = replaceBuf(content, "ğŸŽ¯", "🎯");
content = replaceBuf(content, "ğŸ“ ", "📊");
content = replaceBuf(content, "ğŸŽ‰", "🎉");
content = replaceBuf(content, "ğŸ” ", "🔍");

fs.writeFileSync('c:\\\\Users\\\\Hp\\\\Desktop\\\\meddoc\\\\public\\\\index.html', content);
console.log('Fixed buf');
