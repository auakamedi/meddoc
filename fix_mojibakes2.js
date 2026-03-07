const fs = require('fs');
let content = fs.readFileSync('c:\\\\Users\\\\Hp\\\\Desktop\\\\meddoc\\\\public\\\\index.html', 'utf8');

content = content.replace(/ğŸŽ“/g, '🎓');
content = content.replace(/ğŸŽ¯/g, '🎯');
content = content.replace(/ğŸ“ /g, '📊');
content = content.replace(/ğŸŽ‰/g, '🎉');
content = content.replace(/ğŸ” /g, '🔍');

fs.writeFileSync('c:\\\\Users\\\\Hp\\\\Desktop\\\\meddoc\\\\public\\\\index.html', content, 'utf8');
console.log('Fixed index.html remaining emojis successfully.');
