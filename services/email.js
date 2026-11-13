const nodemailer = require('nodemailer');
const { config } = require('../config');

let transporter = null;

function hasMailConfig() {
    return Boolean(
        config.mail.host
        && !/(^|\.)example\.(com|net|org)\.?$/i.test(config.mail.host)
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
            requireTLS: !config.mail.secure,
            connectionTimeout: 10000,
            greetingTimeout: 10000,
            socketTimeout: 20000,
            auth: {
                user: config.mail.user,
                pass: config.mail.pass
            }
        });
    }

    return transporter;
}

async function sendPasswordResetEmail({ to, temporaryPassword, appName = 'Acik ve Uzaktan Akademi', loginUrl }) {
    const mailer = getTransporter();
    const resolvedLoginUrl = loginUrl || `${config.baseUrl || 'http://localhost:3000'}/login.html`;

    const result = await mailer.sendMail({
        from: config.mail.from,
        to,
        replyTo: config.mail.replyTo || config.mail.from,
        subject: `${appName} - Yeni Sifreniz`,
        text: [
            `${appName} hesabiniz icin yeni sifreniz olusturuldu.`,
            '',
            `Yeni sifreniz: ${temporaryPassword}`,
            '',
            `Giris adresi: ${resolvedLoginUrl}`,
            'Sifreyi kopyalarken basta veya sonda bosluk olmadigindan emin olun.',
            'Guvenlik icin giris yaptiktan sonra sifrenizi degistirin.'
        ].join('\n'),
        html: `
            <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #0f172a;">
                <h2 style="margin-bottom: 12px;">${appName}</h2>
                <p>Hesabiniz icin yeni sifreniz olusturuldu.</p>
                <div style="display: inline-block; padding: 10px 14px; border-radius: 10px; background: #e8eefc; color: #0f172a; font-size: 20px; font-weight: 700; font-family: Consolas, 'Courier New', monospace; letter-spacing: 1px;">${temporaryPassword}</div>
                <p><a href="${resolvedLoginUrl}">Giris sayfasini ac</a></p>
                <p style="font-size: 13px; color: #475569;">Sifreyi kopyalarken basta veya sonda bosluk olmamasina dikkat edin.</p>
                <p>Guvenlik icin giris yaptiktan sonra sifrenizi degistirin.</p>
            </div>
        `
    });
    if (!result.accepted?.length) {
        throw Object.assign(new Error('SMTP did not accept the recipient.'), { code: 'EENVELOPE' });
    }
}

async function sendPaymentReceipt({ to, amount, reference, processedAt }) {
    const money = new Intl.NumberFormat('tr-TR', {style:'currency', currency:'TRY'}).format(Number(amount));
    const date = new Intl.DateTimeFormat('tr-TR', {dateStyle:'long', timeZone:'Europe/Istanbul'}).format(processedAt);
    const result = await getTransporter().sendMail({
        from: config.mail.from, to, replyTo: config.mail.replyTo || config.mail.from,
        subject: 'Premium ödeme onayı | Açık ve Uzaktan Akademi',
        text: ['Premium aboneliği ödemen onaylandı.', 'Tutar: '+money, 'Tarih: '+date,
            'İşlem referansı: '+reference, 'Aboneliğini Profilim bölümünden yönetebilirsin.',
            'Bu e-posta ödeme onayıdır.'].join('\n')
    });
    if (!result.accepted?.length) throw new Error('Payment confirmation was not accepted by SMTP.');
}

module.exports = {
    sendPaymentReceipt,
    hasMailConfig,
    sendPasswordResetEmail
};
