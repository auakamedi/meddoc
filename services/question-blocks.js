const cheerio = require('cheerio');
const { getQuestionMedia, getElementMediaUrl } = require('./question-media');

const allowedTags = new Set(['p', 'div', 'span', 'br', 'strong', 'b', 'em', 'i', 'u', 'sup', 'sub',
    'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col', 'pre']);
const discard = new Set(['script', 'style', 'input', 'button', 'select', 'textarea', 'iframe', 'object', 'embed', 'noscript']);
const richMarkup = /<(?:table|img|picture|svg|sup|sub)\b/i;
const hasContent = node => Number.isInteger(node.image) || Boolean(node.text?.trim()) || (node.children || []).some(hasContent);

function extractQuestionBlocks($, question, media, base) {
    let remaining = 4000;
    const walk = node => {
        if (--remaining < 0) return [];
        if (node.type === 'text') return node.data ? [{ text: node.data.replace(/\s+/g, ' ') }] : [];
        if (!node.name || discard.has(node.name)) return [];
        const element = $(node);
        if (element.is('.hdq_question_number,.hdq_question_after_text,.hdq-options-check,.hdq_toggle')) return [];
        if (node.name === 'svg' || node.name === 'img') {
            const url = getElementMediaUrl($, element, base);
            const index = media.findIndex(item => item.url === url);
            return index >= 0 ? [{ image: index }] : [];
        }
        const children = (node.children || []).flatMap(walk);
        if (node.name === 'picture') return children;
        const tag = /^h[1-6]$/.test(node.name) ? 'p' : node.name;
        if (!allowedTags.has(tag)) return children;
        const attrs = {};
        for (const key of ['rowspan', 'colspan', 'span']) {
            const value = Number(element.attr(key));
            if (Number.isInteger(value) && value > 0 && value <= 100) attrs[key] = value;
        }
        const scope = element.attr('scope');
        if (['row', 'col', 'rowgroup', 'colgroup'].includes(scope)) attrs.scope = scope;
        const imageUrl = element.attr('style')?.includes('background-image') && getElementMediaUrl($, element, base);
        const imageIndex = imageUrl ? media.findIndex(item => item.url === imageUrl) : -1;
        if (imageIndex >= 0) children.unshift({ image: imageIndex });
        return children.length || tag === 'br' ? [{ tag, attrs, children }] : [];
    };
    const body = question.clone();
    body.find('.hdq_answers,.hdq_label_answer,.hdq_question_after_text,.hdq_question_number').remove();
    const questionBlocks = body.contents().toArray().flatMap(walk);
    const optionBlocks = question.find('.hdq_label_answer').toArray().map(label => {
        const copy = $(label).clone();
        copy.find('input,.hdq-options-check,.hdq_toggle').remove();
        let found = false;
        const stripLabel = nodes => {
            for (const node of nodes) {
                if (found) return;
                if (node.type === 'text' && node.data.trim()) {
                    node.data = node.data.replace(/^\s*[A-Z][).:-]\s*/i, '');
                    found = true;
                } else if (node.children) stripLabel(node.children);
            }
        };
        stripLabel(copy.contents().toArray());
        const blocks = copy.contents().toArray().flatMap(walk);
        return blocks.some(hasContent) ? blocks : [];
    });
    return { question: questionBlocks.some(hasContent) ? questionBlocks : [], options: optionBlocks };
}

function getQuestionPresentation(content = {}) {
    content = content || {};
    const media = getQuestionMedia(content);
    if (content.presentation?.version === 1) return { media, ...content.presentation };
    if (typeof content.html !== 'string' || content.html.length > 256 * 1024 || !richMarkup.test(content.html)) {
        return { media, question: [], options: [] };
    }
    const $ = cheerio.load(content.html);
    const question = $('.hdq_question').first();
    if (!question.length) return { media, question: [], options: [] };
    return { media, ...extractQuestionBlocks($, question, media, content.source_page || 'https://lolonolo.com/') };
}

module.exports = { extractQuestionBlocks, getQuestionPresentation };
