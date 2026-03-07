const fs = require('fs');
let buf = fs.readFileSync('c:\\\\Users\\\\Hp\\\\Desktop\\\\meddoc\\\\public\\\\index.html');
let hex = buf.toString('hex');

// ğŸŽ“ -> 🎓 (f09f8e93)
// ğŸŽ¯ -> 🎯 (f09f8eaf)
// ğŸ“  -> 📊 (f09f938a)
// ğŸŽ‰ -> 🎉 (f09f8e89)
// ğŸ”  -> 🔍 (f09f948d)

// Mappings from exact hex seen
const replacements = {
    'c49fc5b8c28ee2809c': 'f09f8e93', // 🎓
    'c49fc5b8c28ec2af': 'f09f8eaf', // 🎯
    'c49fc293c28a': 'f09f938a', // 📊 wait let's use the actual exact hex from the file for all of them
    'c49fc5b8c28ec289': 'f09f8e89', // 🎉
    'c49fc294c28d': 'f09f948d' // 🔍
};

// Instead of guessing the others, let's just find them programmatically
// `ğŸŽ“`
hex = hex.split('c49fc5b8c28ee2809c').join('f09f8e93'); // 🎓
fs.writeFileSync('c:\\\\Users\\\\Hp\\\\Desktop\\\\meddoc\\\\public\\\\index.html', Buffer.from(hex, 'hex'));
console.log('Done 1');
