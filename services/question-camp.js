const normalize = text => String(text ?? '').normalize('NFKC').toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ').trim();

function buildQuestionCamp(entries, random = Math.random) {
    const groups = new Map();
    for (const { question, examKey } of entries) {
        if (!question.answer_known) continue;
        const mediaItems = Array.isArray(question.source_media) ? question.source_media : [];
        const choices = question.options.map((text, index) => JSON.stringify([
            normalize(text),
            mediaItems.filter(media => media.choice_index != null
                ? media.choice_index === index
                : media.option === question.option_labels[index]).map(media => media.url).sort()
        ]));
        const promptMedia = mediaItems.filter(media => media.choice_index == null && !media.option)
            .map(media => media.url).sort();
        const key = JSON.stringify([normalize(question.question_text), promptMedia, [...choices].sort()]);
        const answer = choices[question.correct_idx];
        const group = groups.get(key) || { question, answer, exams: new Set(), conflict: false };
        group.conflict ||= group.answer !== answer;
        group.exams.add(examKey);
        groups.set(key, group);
    }

    const pool = [...groups.values()].filter(group => !group.conflict);
    if (pool.length < 20) return { available: pool.length, questions: [] };

    // Rank repeated questions by weighted random sampling without replacement.
    const repeated = pool.filter(group => group.exams.size > 1)
        .map(group => ({ group, rank: -Math.log(1 - random()) / group.exams.size }))
        .sort((a, b) => a.rank - b.rank).map(({ group }) => group);
    const others = shuffle(pool.filter(group => group.exams.size === 1), random);
    const selected = repeated.slice(0, 14);
    selected.push(...others.slice(0, 20 - selected.length));
    selected.push(...repeated.slice(14, 14 + 20 - selected.length));
    return { available: pool.length, questions: shuffle(selected.map(group => group.question), random) };
}

function shuffle(items, random) {
    for (let index = items.length - 1; index > 0; index--) {
        const other = Math.floor(random() * (index + 1));
        [items[index], items[other]] = [items[other], items[index]];
    }
    return items;
}

module.exports = { buildQuestionCamp };
