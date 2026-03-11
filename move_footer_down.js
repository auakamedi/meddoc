const fs = require('fs');

let registerHtml = fs.readFileSync('public/register.html', 'utf8');

// The footer block starts with <div style="margin-top: 40px; text-align: center;">
// It currently ends before </div>\n    </main>

const footerStart = '<div style="margin-top: 40px; text-align: center;">';
const registerLinkEnd = '</div>\n\n            <div class="login-link">Zaten hesabın var mı? <a href="/login.html">Giriş Yap</a></div>\n';

let parts = registerHtml.split(footerStart);

if (parts.length > 1) {
    let footerAndRemainder = parts[1];
    
    // Split footer from the closing tags
    // The footer has nested divs, so we look for the closing tags of the main container
    let remainderParts = footerAndRemainder.split('</main>');
    
    if (remainderParts.length > 1) {
         let footerContent = footerStart + remainderParts[0].replace(/<\/div>\s*<\/div>\s*$/, '</div>\n');
         
         // Reconstruct the HTML: put the closing tags of .reg-right and main FIRST
         // Then put the footer OUTSIDE of them so it spans the full width at the bottom
         let newHtml = parts[0] + '        </div>\n    </main>\n\n    <!-- Global Footer -->\n    ' + footerContent + remainderParts[1];
         
         // Note: parts[0] currently ends with <div class="login-link">...</div>\n            
         fs.writeFileSync('public/register.html', newHtml);
         console.log('Successfully moved footer outside main container');
    } else {
        console.log('Could not parse closing main tag');
    }
} else {
    // try removing any indentation differences
    console.log('Footer start not found exactly as expected.');
}
