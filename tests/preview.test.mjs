import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import { preparePreview, markdownPreviewRemarkPlugins, markdownUrlTransform } from '../src/lib/markdown.ts';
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
    '<p data-source-line="9999" onclick="alert(1)">测试</p>'].join('\r\n');
  const { html, headings } = render(source);
  assert.deepEqual(headings.map(h => h.line), [4, 13]);
  for (const [block, line] of [['h1', 4], ['h2', 13], ['pre', 15], ['tr', 21], ['p', 23]]) {
    assert.match(html, new RegExp(`<${block}[^>]*data-source-line="${line}"`));
  }
  assert.doesNotMatch(html, /onclick|data-source-line="9999"/);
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
