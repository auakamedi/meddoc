(() => {
    if ('serviceWorker' in navigator) {
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('/service-worker.js', { updateViaCache: 'none' }).catch(() => {});
        }, { once: true });
    }

    const mobileApple = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (!mobileApple && !/Android/i.test(navigator.userAgent)) return;

    const key = 'meddoc-install-dismissed-v1';
    const standalone = matchMedia('(display-mode: standalone)');
    let dismissed = false;
    try { dismissed = localStorage.getItem(key) === 'yes'; } catch {}
    if (dismissed || standalone.matches || navigator.standalone) return;

    const banner = document.createElement('aside');
    banner.className = 'pwa-install';
    banner.setAttribute('aria-label', 'Uygulama kurulumu');
    banner.innerHTML = '<img src="/icons/icon-192x192.png" alt="" width="40" height="40">' +
        '<div><strong>Uygulamayı yükle</strong><p>Akademi’ye ana ekranından ulaş.</p></div>' +
        '<button type="button" class="pwa-install-action">Yükle</button>' +
        '<button type="button" class="pwa-install-close" aria-label="Yükleme bildirimini kapat">×</button>';
    const action = banner.querySelector('.pwa-install-action');
    const message = banner.querySelector('p');
    message.setAttribute('role', 'status');
    let installEvent;

    function close() {
        dismissed = true;
        banner.remove();
        try { localStorage.setItem(key, 'yes'); } catch {}
    }

    window.addEventListener('beforeinstallprompt', event => {
        if (dismissed || standalone.matches) return;
        event.preventDefault();
        installEvent = event;
    });
    window.addEventListener('appinstalled', close);
    standalone.addEventListener?.('change', event => { if (event.matches) close(); });
    banner.querySelector('.pwa-install-close').addEventListener('click', close);
    action.addEventListener('click', async () => {
        if (installEvent) {
            const event = installEvent;
            installEvent = null;
            try {
                await event.prompt();
                if ((await event.userChoice).outcome === 'accepted') close();
                return;
            } catch {}
        }
        message.textContent = mobileApple
            ? 'Safari’de Paylaş → Ana Ekrana Ekle → Ekle.'
            : 'Chrome’da ⋮ menüsünü aç, Uygulamayı yükle veya Ana ekrana ekle seçeneğine dokun.';
    });

    document.addEventListener('DOMContentLoaded', () => {
        if (!dismissed) document.body.append(banner);
    }, { once: true });
})();
