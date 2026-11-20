const cheerio = require('cheerio');

const MAX_INLINE_BYTES = 128 * 1024;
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
    return String(srcset || '').split(',').map(candidate => {
        const [url, size] = candidate.trim().split(/\s+/);
        return { url, size: Number.parseFloat(size) || 0 };
    }).filter(candidate => candidate.url).sort((a, b) => b.size - a.size)[0]?.url;
}

function getElementMediaUrl($, element, base = 'https://lolonolo.com/') {
    const node = element[0];
    if (!node) return null;
    let url;
    if (node.name === 'svg') {
        const svg = element.clone();
        svg.find('script, foreignObject, foreignobject, iframe, object, embed, image').remove();
        svg.find('style').each((_, style) => {
            if (/@import|https?:|url\(\s*[^#]/i.test($(style).text())) $(style).remove();
        });
        svg.find('*').addBack().each((_, child) => {
            for (const [name, value] of Object.entries(child.attribs || {})) {
                if (/^on/i.test(name) || (/^(?:xlink:)?href$/i.test(name) && !value.startsWith('#'))
                    || (name === 'style' && /@import|https?:|url\(\s*[^#]/i.test(value))) $(child).removeAttr(name);
            }
        });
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
    return url || null;
}

function extractQuestionMedia($, question, base = 'https://lolonolo.com/', choices = []) {
    const media = [];
    const labels = question.find('.hdq_label_answer').toArray();
    question.find('img, picture > source, svg, [style*="background-image"]').each((_, node) => {
        if (media.length >= MAX_MEDIA) return false;
        const element = $(node);
        if (element.closest('.hdq_question_after_text, noscript').length || element.parents('svg').length) return;
        if (node.name === 'source' && element.parent().find('img').length) return;
        const url = getElementMediaUrl($, element, base);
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
    if (content.parser_version === 'source-fidelity-5' || typeof content.html !== 'string'
        || content.html.length > 256 * 1024 || !recoverableMarkup.test(content.html)) return stored;

    const $ = cheerio.load(content.html);
    const question = $('.hdq_question').first();
    if (!question.length) return stored;
    const recovered = extractQuestionMedia($, question, base, content.choices);
    const recoveredSlots = new Set(recovered.map(item => item.choice_index ?? item.option ?? 'question'));
    const variants = new Set();
    question.find('img,source').each((_, node) => {
        const element = $(node);
        for (const key of ['src', 'data-src', 'data-lazy-src', 'data-original']) {
            const url = safeMediaUrl(element.attr(key), base);
            if (url) variants.add(url);
        }
        for (const candidate of String(element.attr('srcset') || element.attr('data-srcset') || '').split(',')) {
            const url = safeMediaUrl(candidate.trim().split(/\s+/)[0], base);
            if (url) variants.add(url);
        }
    });
    return [...recovered, ...stored.filter(item =>
        !recovered.some(image => image.url === item.url && image.choice_index === item.choice_index)
        && !(variants.has(item.url) && recoveredSlots.has(item.choice_index ?? item.option ?? 'question'))
    )].slice(0, MAX_MEDIA);
}

module.exports = { extractQuestionMedia, getQuestionMedia, getElementMediaUrl };
