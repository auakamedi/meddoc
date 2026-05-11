
        function openResetPasswordModal(e) {
            if (e) e.preventDefault();
            const email = document.getElementById('email')?.value.trim();
            document.getElementById('resetEmail').value = email || '';
            document.getElementById('resetPasswordModal').style.display = 'flex';
        }

        function closeResetPasswordModal() {
            document.getElementById('resetPasswordModal').style.display = 'none';
        }

        function openGuestContactModal(e) {
            if (e) e.preventDefault();
            document.getElementById('guestContactModal').style.display = 'flex';
        }

        function closeGuestContactModal() {
            document.getElementById('guestContactModal').style.display = 'none';
        }

        window.forgotPassword = function (e) {
            openResetPasswordModal(e);
        };

        document.getElementById('resetPasswordForm').addEventListener('submit', async function (e) {
            e.preventDefault();
            const email = document.getElementById('resetEmail').value.trim();
            const btn = document.getElementById('resetPasswordBtn');
            const btnText = document.getElementById('resetPasswordBtnText');
            const formMsg = document.getElementById('resetPasswordFormMsg');

            formMsg.textContent = '';

            if (!email) {
                document.getElementById('errorText').textContent = 'Lütfen kayıtlı e-posta adresinizi girin.';
                document.getElementById('errorMsg').classList.add('show');
                document.getElementById('successMsg').classList.remove('show');
                return;
            }

            btn.disabled = true;
            formMsg.style.color = '#93a4c3';
            formMsg.textContent = 'Yeni şifre hazırlanıyor...';
            btnText.textContent = 'Gönderiliyor...';

            try {
                const res = await fetch('/api/forgot-password', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email })
                });
                const data = await readJsonSafely(res);
                if (!res.ok) throw new Error(data.error || 'Şifre yenileme e-postası gönderilemedi.');
                document.getElementById('successText').textContent = data.message || 'Yeni şifreniz kayıtlı e-posta adresinize gönderildi.';
                document.getElementById('successMsg').classList.add('show');
                document.getElementById('errorMsg').classList.remove('show');
                formMsg.style.color = '#06d6a0';
                formMsg.textContent = 'Yeni şifreniz e-posta adresinize gönderildi.';
                closeResetPasswordModal();
            } catch (err) {
                document.getElementById('errorText').textContent = err.message || 'Bir hata oluştu.';
                document.getElementById('errorMsg').classList.add('show');
                document.getElementById('successMsg').classList.remove('show');
                formMsg.style.color = '#ef476f';
                formMsg.textContent = err.message || 'Bir hata oluştu.';
            } finally {
                btn.disabled = false;
                btnText.textContent = 'Yeni Şifre Gönder';
            }
        });
    