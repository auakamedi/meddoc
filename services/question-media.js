const cheerio = require('cheerio');

const MAX_INLINE_BYTES = 24 * 1024;
const MAX_MEDIA = 16;
const recoverableMarkup = /<img\b|<picture\b|<svg\b|background-image\s*:/i;

function safeMediaUrl(raw, base) {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    if (/^data:image\/(?:png|jpeg|gif|webp|svg\+xml);base64,[a-z0-9+/=]+$/i.test(raw)) {
        return raw.length <= MAX_INLINE_BYTES * 1.4 ? raw : null;
    }
    try {
        const url = new URL(raw, base);
        if (url.protocol === 'http:') url.protocol = 'https:';
        if (url.protocol !== 'https:' || url.username || url.password || url.port || url.href.length > 2048) return null;
        return url.href;
    } catch {
        return null;
    }
}

function bestSource(srcset) {
    return String(srcset || '').split(',').map(candidate => candidate.trim().split(/\s+/)[0]).filter(Boolean).at(-1);
}

function extractQuestionMedia($, question, base = 'https://lolonolo.com/', choices = []) {
    const media = [];
    const labels = question.find('.hdq_label_answer').toArray();
    question.find('img, picture > source, svg, [style*="background-image"]').each((_, node) => {
        if (media.length >= MAX_MEDIA) return false;
        const element = $(node);
        if (element.closest('.hdq_question_after_text, noscript').length || element.parents('svg').length) return;
        if (node.name === 'source' && element.parent().find('img').length) return;
        let url;
        if (node.name === 'svg') {
            const svg = element.clone();
            svg.find('script, foreignObject, foreignobject, iframe, object, embed, style, image, use').remove();
            svg.attr('xmlns', 'http://www.w3.org/2000/svg');
            const markup = $.html(svg);
            if (Buffer.byteLength(markup) <= MAX_INLINE_BYTES) {
                url = 'data:image/svg+xml;base64,' + Buffer.from(markup).toString('base64');
            }
        } else {
            const styleUrl = element.attr('style')?.match(/background-image\s*:\s*url\(\s*["']?([^"'\s)]+)/i)?.[1];
            const pictureSource = element.closest('picture').find('source').first();
            const candidates = [
                element.attr('data-src'), element.attr('data-lazy-src'), element.attr('data-original'),
                bestSource(element.attr('data-srcset') || element.attr('srcset')),
                bestSource(pictureSource.attr('data-srcset') || pictureSource.attr('srcset')),
                element.attr('src'), styleUrl
            ];
            url = candidates.map(value => safeMediaUrl(value, base)).find(Boolean);
        }
        if (!url) return;
        const index = labels.indexOf(element.closest('.hdq_label_answer')[0]);
        const choiceIndex = index < 0 ? null : index;
        if (!media.some(item => item.url === url && item.choice_index === choiceIndex)) {
            media.push({ url, alt: element.attr('alt') || element.attr('aria-label') || '', option: choices?.[index]?.label || null, choice_index: choiceIndex });
        }
    });
    return media;
}

function getQuestionMedia(content = {}) {
    content = content || {};
    const base = content.source_page || 'https://lolonolo.com/';
    const stored = (Array.isArray(content.media) ? content.media : []).slice(0, MAX_MEDIA)
        .map(item => ({ ...item, url: safeMediaUrl(item?.url, base) })).filter(item => item.url);
    if (content.parser_version === 'source-fidelity-4' || typeof content.html !== 'string'
        || content.html.length > 256 * 1024 || !recoverableMarkup.test(content.html)) return stored;

    const $ = cheerio.load(content.html);
    const question = $('.hdq_question').first();
    if (!question.length) return stored;
    const recovered = extractQuestionMedia($, question, base, content.choices);
    const recoveredSlots = new Set(recovered.map(item => item.choice_index ?? item.option ?? 'question'));
    return [...recovered, ...stored.filter(item => !recoveredSlots.has(item.choice_index ?? item.option ?? 'question'))].slice(0, MAX_MEDIA);
}

module.exports = { extractQuestionMedia, getQuestionMedia };
