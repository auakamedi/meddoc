for (const canvas of document.querySelectorAll('.auth-space')) {
    const panel = canvas.parentElement;
    const layout = panel.closest('.auth-layout');
    const mobile = matchMedia('(max-width: 900px)');
    const context = canvas.getContext('2d');
    if (!context) continue;

    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const stars = Array.from({ length: 115 }, () => ({
        x: Math.random(), y: Math.random(), size: 0.35 + Math.random() * 1.2,
        drift: 4 + Math.random() * 12, phase: Math.random() * Math.PI * 2
    }));
    let width = 0, height = 0, frame = 0, nextPaint = 0;
    let targetX = 0, targetY = 0, offsetX = 0, offsetY = 0, scrollPosition = 0;

    function render(time) {
        if (!width || !height) return;
        const elapsed = motion.matches ? 0 : time / 1000;
        context.clearRect(0, 0, width, height);
        for (const star of stars) {
            const x = (star.x * width + elapsed * star.drift) % width;
            const y = star.y * height;
            context.fillStyle = 'rgba(211,225,255,' + (0.44 + Math.sin(elapsed * 1.5 + star.phase) * 0.27) + ')';
            context.beginPath();
            context.arc(x, y, star.size, 0, Math.PI * 2);
            context.fill();
        }

        offsetX += (targetX - offsetX) * 0.14;
        offsetY += (targetY - offsetY) * 0.14;
        const scroll = mobile.matches && !motion.matches ? scrollPosition : 0;
        const x = width * 0.86 + offsetX - Math.min(scroll * 0.11, width * 0.21);
        const y = (mobile.matches ? Math.min(height * 0.18, 76) : height * 0.18)
            + offsetY + scroll * 0.86;
        const halo = context.createRadialGradient(x, y, 0, x, y, 28);
        halo.addColorStop(0, '#c4f4ffe6');
        halo.addColorStop(0.2, '#8cc9ff66');
        halo.addColorStop(1, '#8cc9ff00');
        context.fillStyle = halo;
        context.fillRect(x - 28, y - 28, 56, 56);
        context.fillStyle = '#f6fdff';
        context.beginPath();
        context.moveTo(x, y - 13);
        context.lineTo(x + 2, y - 2);
        context.lineTo(x + 10, y);
        context.lineTo(x + 2, y + 2);
        context.lineTo(x, y + 13);
        context.lineTo(x - 2, y + 2);
        context.lineTo(x - 10, y);
        context.lineTo(x - 2, y - 2);
        context.fill();
    }

    function animate(time) {
        if (time >= nextPaint) {
            nextPaint = time + 30;
            render(time);
        }
        frame = requestAnimationFrame(animate);
    }

    function syncMotion() {
        cancelAnimationFrame(frame);
        if (motion.matches) {
            targetX = targetY = offsetX = offsetY = 0;
            render(0);
        } else if (!document.hidden) {
            frame = requestAnimationFrame(animate);
        }
    }

    function resize() {
        const bounds = mobile.matches ? layout : panel;
        width = bounds.clientWidth;
        height = bounds.clientHeight;
        const scale = Math.min(devicePixelRatio || 1, 1.5);
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        context.setTransform(scale, 0, 0, scale, 0, 0);
        render(performance.now());
    }

    const observer = new ResizeObserver(resize);
    observer.observe(panel);
    observer.observe(layout);
    mobile.addEventListener('change', resize);
    function updateScroll() { scrollPosition = Math.max(0, window.scrollY); }
    window.addEventListener('scroll', updateScroll, { passive: true });
    updateScroll();

    panel.addEventListener('pointermove', event => {
        if (event.pointerType !== 'mouse' || motion.matches) return;
        const bounds = panel.getBoundingClientRect();
        targetX = ((event.clientX - bounds.left) / bounds.width - 0.5) * 48;
        targetY = ((event.clientY - bounds.top) / bounds.height - 0.5) * 34;
    });
    panel.addEventListener('pointerleave', () => { targetX = targetY = 0; });
    motion.addEventListener('change', syncMotion);
    document.addEventListener('visibilitychange', syncMotion);
    syncMotion();
}
