(function () {
    const blockedKeyCombos = [
        (event) => event.key === 'F12',
        (event) => event.ctrlKey && event.shiftKey && ['I', 'J', 'C'].includes(String(event.key || '').toUpperCase()),
        (event) => event.ctrlKey && ['U', 'S', 'P'].includes(String(event.key || '').toUpperCase()),
        (event) => event.metaKey && event.altKey && ['I', 'J', 'C', 'U', 'S', 'P'].includes(String(event.key || '').toUpperCase())
    ];

    function block(event) {
        event.preventDefault();
        event.stopPropagation();
        return false;
    }

    document.addEventListener('contextmenu', block, { capture: true });
    document.addEventListener('copy', block, { capture: true });
    document.addEventListener('cut', block, { capture: true });
    document.addEventListener('dragstart', block, { capture: true });
    document.addEventListener('selectstart', block, { capture: true });

    document.addEventListener('keydown', function (event) {
        if (blockedKeyCombos.some((matches) => matches(event))) {
            block(event);
        }
    }, { capture: true });

    document.addEventListener('visibilitychange', function () {
        if (document.hidden) return;
        const probe = window.outerWidth - window.innerWidth > 220 || window.outerHeight - window.innerHeight > 220;
        if (probe) {
            document.documentElement.classList.add('devtools-open');
        } else {
            document.documentElement.classList.remove('devtools-open');
        }
    });
})();
