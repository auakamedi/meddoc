const nodemailer = require('nodemailer');
const { config } = require('../config');

let transporter = null;

function hasMailConfig() {
    return Boolean(
        config.mail.host
        && config.mail.port
        && config.mail.user
        && config.mail.pass
        && config.mail.from
    );
}

function getTransporter() {
    if (!hasMailConfig()) {
        throw new Error('SMTP configuration is missing.');
    }

    if (!transporter) {
        transporter = nodemailer.createTransport({
            host: config.mail.host,
            port: config.mail.port,
            secure: config.mail.secure,
            auth: {
                user: config.mail.user,
                pass: config.mail.pass
            }
        });
    }

    return transporter;
}

async function sendPasswordResetEmail({ to, temporaryPassword }) {
    const mailer = getTransporter();
    const appName = 'Acik ve Uzaktan Akademi';
    const loginUrl = `${config.baseUrl || 'http://localhost:3000'}/login.html`;

    await mailer.sendMail({
        from: config.mail.from,
        to,
        replyTo: config.mail.replyTo || config.mail.from,
        subject: `${appName} - Yeni Sifreniz`,
        text: [
            `${appName} hesabiniz icin yeni sifreniz olusturuldu.`,
            '',
            `Yeni sifreniz: ${temporaryPassword}`,
            '',
            `Giris adresi: ${loginUrl}`,
            'Guvenlik icin giris yaptiktan sonra sifrenizi degistirin.'
        ].join('\n'),
        html: `
            <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #0f172a;">
                <h2 style="margin-bottom: 12px;">${appName}</h2>
                <p>Hesabiniz icin yeni sifreniz olusturuldu.</p>
                <p style="font-size: 18px; font-weight: 700; letter-spacing: 0.4px;">${temporaryPassword}</p>
                <p><a href="${loginUrl}">Giris sayfasini ac</a></p>
                <p>Guvenlik icin giris yaptiktan sonra sifrenizi degistirin.</p>
            </div>
        `
    });
}

module.exports = {
    hasMailConfig,
    sendPasswordResetEmail
};
