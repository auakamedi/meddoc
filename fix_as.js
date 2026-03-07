const fs = require('fs');
let content = fs.readFileSync('c:\\\\Users\\\\Hp\\\\Desktop\\\\meddoc\\\\public\\\\index.html', 'utf8');

content = content.replace(/İÅžLEM/g, 'İŞLEM');
content = content.replace(/YANLIÅž/g, 'YANLIŞ');
content = content.replace(/Åžifre/g, 'Şifre');

fs.writeFileSync('c:\\\\Users\\\\Hp\\\\Desktop\\\\meddoc\\\\public\\\\index.html', content, 'utf8');
console.log('Fixed As successfully.');
