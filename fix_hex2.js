const fs = require('fs');
let buf = fs.readFileSync('c:\\\\Users\\\\Hp\\\\Desktop\\\\meddoc\\\\public\\\\index.html');
let hex = buf.toString('hex');

// 🎯 -> c49fc5b8c28ec2af -> f09f8eaf
hex = hex.split('c49fc5b8c28ec2af').join('f09f8eaf');

// 📊 -> c49fc5b8e2809cc29d -> f09f938a
hex = hex.split('c49fc5b8e2809cc29d').join('f09f938a');

// 🎉 -> c49fc5b8c28ee280b0 -> f09f8e89
hex = hex.split('c49fc5b8c28ee280b0').join('f09f8e89');

// 🔍 -> c49fc5b8e2809dc28d -> f09f948d
hex = hex.split('c49fc5b8e2809dc28d').join('f09f948d');

fs.writeFileSync('c:\\\\Users\\\\Hp\\\\Desktop\\\\meddoc\\\\public\\\\index.html', Buffer.from(hex, 'hex'));
console.log('Done 2');
