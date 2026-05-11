
        if (localStorage.getItem('token')) window.location.href = '/';

        (async function applyBranding() {
            try {
                const r = await fetch('/api/data/settings');
                const s = await r.json();
                if (s.site_name) {
                    document.title = s.site_name + ' - Giris Yap';
                }
                if (s.site_favicon_url) {
                    let ico = document.querySelector("link[rel='icon']");
                    if (!ico) { ico = document.createElement('link'); ico.rel = 'icon'; document.head.appendChild(ico); }
                    ico.href = s.site_favicon_url;
                }
                if (s.site_logo_url) {
                    const logoIcon = document.querySelector('.brand-logo .logo-icon');
                    if (logoIcon) logoIcon.innerHTML = `<img src="${s.site_logo_url}" alt="Logo" style="width:100%;height:100%;object-fit:contain">`;
                }
            } catch (e) { }
        })();
        // Toggle password visibility
        document.getElementById('togglePassword').addEventListener('click', () => {
            const pwd = document.getElementById('password');
            const icon = document.querySelector('#togglePassword i');
            if (pwd.type === 'password') {
                pwd.type = 'text';
                icon.className = 'bi bi-eye-slash';
            } else {
                pwd.type = 'password';
                icon.className = 'bi bi-eye';
            }
        });

        document.getElementById('loginForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const email = document.getElementById('email').value.trim();
            const password = document.getElementById('password').value;
            const errorMsg = document.getElementById('errorMsg');
            const submitBtn = document.getElementById('submitBtn');

            errorMsg.classList.remove('show');
            submitBtn.disabled = true;
            document.getElementById('btnText').textContent = 'Giriş yapılıyor...';
            document.getElementById('btnSpinner').style.display = 'inline-block';

            try {
                const res = await fetch('/api/login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email, password })
                });

                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Giriş başarısız');

                localStorage.setItem('token', data.token);
                localStorage.setItem('user', JSON.stringify(data.user));

                // Show success
                document.getElementById('successText').textContent = 'Giriş başarılı! Yönlendiriliyorsunuz...';
                document.getElementById('successMsg').classList.add('show');

                setTimeout(() => {
                    if (data.user.role === 'admin') {
                        window.location.href = '/admin.html';
                    } else {
                        window.location.href = '/';
                    }
                }, 800);
            } catch (err) {
                document.getElementById('errorText').textContent = err.message;
                errorMsg.classList.add('show');
                submitBtn.disabled = false;
                document.getElementById('btnText').textContent = 'Giriş Yap';
                document.getElementById('btnSpinner').style.display = 'none';
            }
        });
    