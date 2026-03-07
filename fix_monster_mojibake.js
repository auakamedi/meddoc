const fs = require('fs');
const path = require('path');

const exactReplacements = {
    'Ödeme': 'Ödeme',
    'Eğer': 'Eğer',
    'kayıtlıysa': 'kayıtlıysa',
    'şifre': 'şifre',
    'sıfırlama': 'sıfırlama',
    'bağlantısı': 'bağlantısı',
    'gönderildi': 'gönderildi',
    'oluşturuldu': 'oluşturuldu',
    'yazdırıldı': 'yazdırıldı',
    'sıfırlanamadı': 'sıfırlanamadı',
    '->': '->',
    'Geçici': 'Geçici',
    'Şifre': 'Şifre',
    'Doğru': 'Doğru',
    'Çıkmış': 'Çıkmış',
    '🚀': '🚀',
    '🏛️': '🏛️',
    '📂': '📂',
    '📖': '📖',
    '✅': '✅',
    '⚪': '⚪',
    '❌': '❌',
    '📊': '📊',
    '⚠️': '⚠️',
    '💥': '💥',
    'ÖZET': 'ÖZET',
    'bulunamadı': 'bulunamadı',
    'tamamlandı': 'tamamlandı',
    'Bölüm': 'Bölüm',
    'Üniversite': 'Üniversite',
    'Başlıyor': 'Başlıyor',
    'Başarılı': 'Başarılı',
    '—': '—'
};

const processDir = (dir) => {
    let modifiedAny = false;
    if (!fs.existsSync(dir)) return false;
    const files = fs.readdirSync(dir);
    for (const file of files) {
        if (file === 'node_modules' || file === '.git' || file === '.vscode' || file === '.gemini') continue;
        const fullPath = path.join(dir, file);
        const stat = fs.statSync(fullPath);
        if (stat.isDirectory()) {
            if (processDir(fullPath)) modifiedAny = true;
        } else if (stat.isFile() && (fullPath.endsWith('.html') || fullPath.endsWith('.js') || fullPath.endsWith('.jsx'))) {
            try {
                let content = fs.readFileSync(fullPath, 'utf8');
                let original = content;
                for (const [bad, good] of Object.entries(exactReplacements)) {
                    content = content.split(bad).join(good);
                }
                if (original !== content) {
                    fs.writeFileSync(fullPath, content, 'utf8');
                    console.log('Fixed monster mojibake in:', fullPath);
                    modifiedAny = true;
                }
            } catch (e) { }
        }
    }
    return modifiedAny;
};

processDir('c:\\\\Users\\\\Hp\\\\Desktop\\\\meddoc');
