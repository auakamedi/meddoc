const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getQuestionPresentation } = require('../services/question-blocks');
const { parseSourceQuestions } = require('../scraper/source-questions');

const flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children || [])]);

test('table rows, merged cells, formula formatting and option tables survive without executable markup', () => {
    const html = `<div class="hdq_question"><h3 class="hdq_question_heading"><span class="hdq_question_number">#1.</span>
        Aşağıdaki tabloya göre x<sup>2</sup> kaçtır?
        <table onclick="alert(1)"><tr><th colspan="2">Yıllar</th></tr><tr><td rowspan="2">2026</td><td>20</td></tr><tr><td>30</td></tr></table></h3>
        <label class="hdq_label_answer"><input title="A) Bir" value="1"><span>A) <table><tr><td>Bir</td></tr></table></span></label>
        <div class="hdq_question_after_text">Doğru cevap A<script>alert(1)</script></div><script>alert(2)</script></div>`;
    const result = getQuestionPresentation({ html });
    const question = flatten(result.question);
    assert.equal(question.filter(node => node.tag === 'table').length, 1);
    assert.equal(question.filter(node => node.tag === 'tr').length, 3);
    assert.ok(question.some(node => node.tag === 'sup'));
    assert.ok(question.some(node => node.attrs?.rowspan === 2));
    assert.ok(question.some(node => node.attrs?.colspan === 2));
    assert.equal(flatten(result.options[0]).filter(node => node.tag === 'table').length, 1);
    assert.doesNotMatch(JSON.stringify(result), /onclick|alert\(|Doğru cevap|hdq_question_number/);
});

test('highest resolution and original graphic placement are retained for old and new records', () => {
    const html = `<div class="hdq_question"><div class="hdq_question_featured_image"><img src="/original.png" srcset="/original.png 672w, /small.png 300w"></div>
        <h3 class="hdq_question_heading">#1. Grafik neyi gösteriyor?</h3>
        <label class="hdq_label_answer"><input title="A) Bir" value="1"><span>A) Bir</span></label>
        <label class="hdq_label_answer"><input title="B) İki" value="0"><span>B) İki</span></label></div>`;
    const old = getQuestionPresentation({ html, parser_version: 'source-fidelity-4', media: [{ url: 'https://lolonolo.com/small.png' }] });
    assert.equal(old.media[0].url, 'https://lolonolo.com/original.png');
    assert.equal(flatten(old.question)[1].image, 0);
    const parsed = parseSourceQuestions(html)[0];
    assert.equal(parsed.source_content.parser_version, 'source-fidelity-5');
    assert.equal(parsed.source_content.presentation.version, 1);
    assert.deepEqual(getQuestionPresentation(parsed.source_content).question, old.question);
});

test('SVG chart symbols are kept while scripts, handlers and external references are removed', () => {
    const html = `<div class="hdq_question"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="alert(1)">
        <defs><symbol id="bar"><rect width="3" height="8"/></symbol></defs><use href="#bar"/><use href="https://example.test/s.svg#bar"/>
        <script>alert(1)</script></svg></div>`;
    const result = getQuestionPresentation({ html });
    const svg = Buffer.from(result.media[0].url.split(',')[1], 'base64').toString();
    assert.match(svg, /href="#bar"/);
    assert.doesNotMatch(svg, /onload|script|example.test/);
});
