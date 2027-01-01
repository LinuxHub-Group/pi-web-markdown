import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import { preparePreview, preparePreviewSection, markdownPreviewRemarkPlugins, markdownUrlTransform } from '../src/lib/markdown.ts';
import { previewSections } from '../src/lib/preview-sections.ts';
import { splitMarkdownBlocks } from '../src/lib/markdown-blocks.ts';
import { splitMarkdownMetadata } from '../src/lib/frontmatter.ts';
import { readHeadings } from '../src/lib/reading.ts';
import { prepareAssets } from '../src/lib/attachments.ts';

function render(source) {
  const { body } = splitMarkdownMetadata(source);
  const { text, plugins } = preparePreview(source, body);
  const html = renderToStaticMarkup(createElement(Markdown, {
    remarkPlugins: markdownPreviewRemarkPlugins, rehypePlugins: plugins, urlTransform: markdownUrlTransform,
  }, text));
  return { html, headings: readHeadings(source, body) };
}

test('rendered headings, code and table rows expose original lines after metadata and math expansion', () => {
  const source = ['---', 'title: 采样', '---', '# 参数', '', '$$x^2$$', '', '\\[ y^2 \\]', '',
    '$$a', 'b$$', '', '## 结果', '', '```c', 'TIM1_CCR4 = 5;', '```', '', '|型号|', '|---|', '|STM32G431|', '',
    '<p data-source-line="9999" data-source-end="9999" onclick="alert(1)">测试</p>'].join('\r\n');
  const { html, headings } = render(source);
  assert.deepEqual(headings.map(h => h.line), [4, 13]);
  for (const [block, line] of [['h1', 4], ['h2', 13], ['pre', 15], ['tr', 21], ['p', 23]]) {
    assert.match(html, new RegExp(`<${block}[^>]*data-source-line="${line}"`));
  }
  assert.match(html, /<pre [^>]*data-source-end="17"/);
  assert.doesNotMatch(html, /onclick|data-source-(?:line|end)="9999"/);
});

test('section boundaries keep blocks intact, and navigation uses original lines through metadata and math', () => {
  const block = ['## 采样', '', '```c', '# not a heading', '', 'int adc;', '```', '', '| CH |', '| --- |', '| 123 |', '', '$$', 'x', '', 'y', '$$', '', ''].join('\r\n');
  const source = '\uFEFF---\r\ntitle: PWM\r\n---\r\n' + block.repeat(1600) + '<a id="end"></a>\r\n\r\n$$x^2$$\r\n\r\n## **End**\r\n\r\nTIM1_CCR4';
  const { body } = splitMarkdownMetadata(source);
  const sections = previewSections(source, body);
  assert.ok(sections.length > 100);
  assert.equal(sections.map(s => s.text).join(''), body);
  let offset = 3;
  for (const section of sections) {
    assert.equal(section.offset, offset);
    assert.equal((section.text.match(/```/g) ?? []).length % 2, 0);
    assert.equal((section.text.match(/\$\$/g) ?? []).length % 2, 0);
    assert.equal((section.text.match(/\| CH \|/g) ?? []).length, (section.text.match(/\| 123 \|/g) ?? []).length);
    offset += section.text.split('\n').length - 1;
  }
  const headings = readHeadings(source, body);
  assert.equal(headings.length, 1601);
  assert.deepEqual(headings.at(-1), { depth: 2, line: offset - 1, text: 'End' });
  const end = sections.at(-1);
  const { text, plugins } = preparePreviewSection(end.text, end.offset);
  const html = renderToStaticMarkup(createElement(Markdown, {
    remarkPlugins: markdownPreviewRemarkPlugins, rehypePlugins: plugins, urlTransform: markdownUrlTransform,
  }, text));
  assert.ok(html.includes(`data-source-line="${offset + 1}">TIM1_CCR4`));
  assert.match(html, /id="user-content-end"/);
});

test('never break a loose list, display formula, HTML wrapper or global reference definition', () => {
  for (const source of ['- a\n\n- b', '\\[\n\nx\n\n\\]', '<details>\n\na\n\n</details>', '[go][ref]\n\n[ref]: /ok', 'A[^1]\n\n[^1]: text']) {
    assert.deepEqual(splitMarkdownBlocks(source), [source]);
  }
  assert.deepEqual(previewSections('x'.repeat(150000), 'x'.repeat(150000)), []);
});

test('portable Markdown links survive rendering and hostile attachment captions stay inert', () => {
  const { assets, text } = prepareAssets([
    new File(['image'], '波形](`fake`)![x](https://bad.invalid/1).png', { type: 'image/png' }),
    new File(['pdf'], '参考[版本1]<script>.pdf', { type: 'application/pdf' }),
  ]);
  const { html } = render(text);
  assert.ok(html.includes(`src="assets/${assets[0].name}"`));
  assert.ok(html.includes(`href="assets/${assets[1].name}"`));
  assert.equal(html.match(/<img /g).length, 1);
  assert.equal(html.match(/<a /g).length, 1);
  assert.doesNotMatch(html, /<script|(?:src|href)="http/);
});
