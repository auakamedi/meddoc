
        async function readJsonSafely(res) {
            const raw = await res.text();
            try {
                return raw ? JSON.parse(raw) : {};
            } catch {
                if (!res.ok) {
                    throw new Error('Sunucu beklenmeyen bir yanit dondurdu.');
                }
                return {};
            }
        }

        document.getElementById('guestContactForm').addEventListener('submit', async function (e) {
            e.preventDefault();
            const btn = document.getElementById('guestContactBtn');
            const btnText = document.getElementById('guestContactBtnText');
            const payload = {
                name: document.getElementById('guestContactName').value.trim(),
                email: document.getElementById('guestContactEmail').value.trim(),
                subject: document.getElementById('guestContactSubject').value.trim(),
                message: document.getElementById('guestContactMessage').value.trim(),
                source: 'login'
            };

            if (!payload.name || !payload.email || !payload.message) {
                document.getElementById('errorText').textContent = 'Ad, e-posta ve mesaj zorunludur.';
                document.getElementById('errorMsg').classList.add('show');
                document.getElementById('successMsg').classList.remove('show');
                return;
            }

            btn.disabled = true;
            btnText.textContent = 'Gönderiliyor...';

            try {
                const res = await fetch('/api/contact', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
                const data = await readJsonSafely(res);
                if (!res.ok) throw new Error(data.error || 'Mesaj gonderilemedi.');
                this.reset();
                closeGuestContactModal();
                document.getElementById('successText').textContent = data.message || 'Mesajınız iletildi.';
                document.getElementById('successMsg').classList.add('show');
                document.getElementById('errorMsg').classList.remove('show');
            } catch (err) {
                document.getElementById('errorText').textContent = err.message || 'Mesaj gonderilemedi.';
                document.getElementById('errorMsg').classList.add('show');
                document.getElementById('successMsg').classList.remove('show');
            } finally {
                btn.disabled = false;
                btnText.textContent = 'Mesaj Gönder';
            }
        });
    