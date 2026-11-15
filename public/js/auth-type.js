if (matchMedia('(prefers-reduced-motion: no-preference)').matches) {
    for (const paragraph of document.querySelectorAll('.auth-landing-copy')) {
        const text = paragraph.textContent;
        const animated = document.createElement('span');
        animated.setAttribute('aria-hidden', 'true');
        let index = 0;

        for (const part of text.split(/(\s+)/)) {
            if (!part.trim()) {
                animated.append(part);
                continue;
            }
            const word = document.createElement('span');
            word.className = 'auth-type-word';
            for (const character of part) {
                const letter = document.createElement('span');
                letter.className = 'auth-type-letter';
                letter.style.setProperty('--type-delay', (1050 + index++ * 16) + 'ms');
                letter.textContent = character;
                word.append(letter);
            }
            animated.append(word);
        }

        const accessible = document.createElement('span');
        accessible.className = 'auth-type-accessible';
        accessible.textContent = text;
        paragraph.replaceChildren(accessible, animated);
        // Restore the original text after the reveal so it no longer depends on animation state.
        const finish = () => { paragraph.textContent = text; };
        const letters = animated.querySelectorAll('.auth-type-letter');
        letters[letters.length - 1]?.addEventListener('animationend', finish, { once: true });
        setTimeout(finish, 1250 + index * 16);
    }
}
