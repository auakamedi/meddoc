const fs = require('fs');

// 1. Read both files
let loginHtml = fs.readFileSync('public/login.html', 'utf8');
let registerHtml = fs.readFileSync('public/register.html', 'utf8');

// 2. Extract the footer block from login.html
const startMarker = '<div style="margin-top: 40px; text-align: center;">';
const endMarker = '</div>\r\n    </div>\r\n    </main>';
// try to catch variations in line endings
const endMarkerAlt = '</div>\n    </div>\n    </main>';

let footerBlock = '';
let loginParts = loginHtml.split(startMarker);

if (loginParts.length > 1) {
    let remainder = loginParts[1];
    let subParts = remainder.split('</main>');
    if (subParts.length > 1) {
        footerBlock = startMarker + subParts[0];

        // Restore login.html to original state
        loginHtml = loginParts[0] + '    </div>\n    </main>' + subParts.slice(1).join('</main>');
        fs.writeFileSync('public/login.html', loginHtml);
        console.log('Restored login.html');
    }
} else {
    console.log('Could not find footer in login.html');
}

// 3. Inject into register.html, replacing the existing small footer
if (footerBlock) {
    const regStartMarker = '<div style="text-align:center;margin-top:16px;font-size:11px;color:#4a5a80">';
    let regParts = registerHtml.split(regStartMarker);
    if (regParts.length > 1) {
        let regSubParts = regParts[1].split('</main>');
        if (regSubParts.length > 1) {
            registerHtml = regParts[0] + footerBlock + '\n    </main>' + regSubParts.slice(1).join('</main>');
            fs.writeFileSync('public/register.html', registerHtml);
            console.log('Injected footer into register.html');
        }
    } else {
        console.log('Could not find small footer in register.html');
    }
}
