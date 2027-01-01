import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import { Text } from '@codemirror/state';
import { preparePreview, preparePreviewSection, markdownPreviewRemarkPlugins, markdownUrlTransform } from '../src/lib/markdown.ts';
import { previewSections } from '../src/lib/preview-sections.ts';
import { createPreviewQueue, previewDelay } from '../src/lib/preview-queue.ts';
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

test('sectioning starts at 32 Ki UTF-16 units of body, not file bytes or metadata', () => {
  const metadata = '---\ntitle: 采样\n---\n';
  const body = ('🔬'.repeat(511) + '\n\n').repeat(32);
  const smaller = body.slice(0, -1);
  assert.equal(body.length, 32 * 1024);
  assert.deepEqual(previewSections(metadata + smaller, smaller), []);
  const sections = previewSections(metadata + body, body);
  assert.equal(sections.length, 4);
  assert.equal(sections[0].offset, 3);
  assert.equal(sections.map(section => section.text).join(''), body);
});

test('split preview coalesces medium drafts and waits for idle on large ones without flattening', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const published = [];
  const queue = createPreviewQueue(content => published.push(content));
  for (const [size, delay] of [[32 * 1024, 100], [256 * 1024, 100], [256 * 1024 + 1, 300]]) {
    const draft = Text.of(['字'.repeat(size)]);
    const next = draft.replace(0, 1, Text.of(['改']));
    t.mock.method(draft, 'toString', assert.fail);
    t.mock.method(next, 'toString', assert.fail);
    queue.update(draft, previewDelay('split', draft));
    t.mock.timers.tick(delay - 1);
    queue.update(next, previewDelay('split', next));
    assert.equal(published.length, 0);
    if (size > 256 * 1024) {
      t.mock.timers.tick(299);
      assert.equal(published.length, 0);
    }
    t.mock.timers.tick(1);
    assert.equal(published.shift(), next);
  }
  t.mock.timers.tick(500);
  assert.equal(published.length, 0);
});

test('small notes, disk snapshots and preview mode bypass pending drafts; teardown cancels file work', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const published = [];
  const queue = createPreviewQueue(content => published.push(content));
  const saved = '🔬'.repeat(16 * 1024);
  const large = Text.of([saved]);
  const small = Text.of([saved.slice(0, -2) + '字']);
  for (const [mode, current] of [['split', small], ['split', saved], ['preview', large]]) {
    queue.update(large, previewDelay('split', large));
    queue.update(current, previewDelay(mode, current));
    assert.equal(published.shift(), current);
    t.mock.timers.tick(500);
    assert.equal(published.length, 0);
  }
  queue.update(large, previewDelay('split', large));
  queue.cancel();
  t.mock.timers.tick(500);
  assert.equal(published.length, 0);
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
