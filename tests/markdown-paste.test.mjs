import assert from 'node:assert/strict';
import test from 'node:test';
import { markdownPaste } from '../src/lib/markdown-paste.ts';
import { clipboardAssets, prepareAssets } from '../src/lib/attachments.ts';

const clipboard = (formats) => ({ getData: (key) => formats[key] ?? '' });
const convert = (html, plain = '') => markdownPaste(clipboard({ 'text/html': html, 'text/plain': plain }));

test('explicit Markdown wins over rendered HTML, without trimming the source', () => {
  const source = '## 采样\n\n```c\n\tread();\n```\n';
  for (const mime of ['text/markdown', 'text/x-markdown']) {
    const formats = { [mime]: source, 'text/html': '<h2>采样</h2>', 'text/plain': '采样' };
    assert.equal(markdownPaste(clipboard(formats)), source);
    assert.equal(markdownPaste(clipboard({ ...formats, 'text/plain': source })), null);
  }
});

test('keep plain paste for indented C, styling-only spans, ordinary tabs and files', () => {
  const code = '\tif (a < b) {\r\n\t\tgo();\r\n\t}\r\n';
  assert.equal(convert('', code), null);
  assert.equal(convert('<div><span style="color:red">if</span> …</div>', code), null);
  assert.equal(convert('', 'a\tb\nc\td'), null);
  assert.equal(markdownPaste(clipboard({ 'image/png': 'not text' })), null);
});

test('web and AI fragments retain structure, inline markup and Chinese', () => {
  const html = '<!--StartFragment--><h1>中文</h1><p><strong>粗体</strong> 与 <em>斜体</em></p>' +
    '<blockquote>注意</blockquote><ul><li>A<ul><li>B</li></ul></li><li>C</li></ul>' +
    '<p>见 <a href="https://example.org/doc">资料</a> 和 <code>TIM1_CCR4</code></p><!--EndFragment-->';
  assert.equal(convert(html, '中文'), '# 中文\n\n**粗体** 与 *斜体*\n\n> 注意\n\n- A\n  - B\n- C\n\n见 [资料](https://example.org/doc) 和 `TIM1_CCR4`');
  assert.equal(convert('<ol start="3"><li>A</li><li>B</li></ol>'), '3. A\n4. B');
});

test('preformatted C keeps tabs, angle brackets and safe fenced code language', () => {
  const html = '<pre><code class="hljs language-c">  if (x &lt; y) {\n\tgo();\n  }\n</code></pre>';
  assert.equal(convert(html), '```c\n  if (x < y) {\n\tgo();\n  }\n```');
  assert.equal(convert('<pre>```\n内容\n```</pre>'), '````\n```\n内容\n```\n````');
});

test('Excel td-only header, web th header and explicit TSV yield the same simple GFM table', () => {
  const tsv = '参数\t值\r\nPWM\t20|k\r\n';
  const table = '| 参数 | 值 |\n| - | - |\n| PWM | 20\\|k |';
  for (const cell of ['td', 'th']) {
    const html = `<table><tr><${cell}>参数</${cell}><${cell}>值</${cell}></tr><tr><td>PWM</td><td>20|k</td></tr></table>`;
    assert.equal(convert(html, tsv), table);
  }
  assert.equal(markdownPaste(clipboard({ 'text/tab-separated-values': tsv })), table);
});

test('leave ragged, quoted or oversized TSV to plain paste', () => {
  for (const tsv of ['a\tb\nc', 'a\tb\n"x"\ty', 'a\tb\n'.repeat(5001), `a\tb\nc\t${'x'.repeat(1024 * 1024)}`]) {
    assert.equal(markdownPaste(clipboard({ 'text/tab-separated-values': tsv })), null);
  }
});

test('prefer HTML over TSV without flattening unsupported tables into TSV', () => {
  const paste = html => markdownPaste(clipboard({ 'text/html': html, 'text/tab-separated-values': 'a\tb\nc\td' }));
  assert.equal(paste('<b>标题</b>'), '**标题**');
  assert.equal(paste('<table><tr><td colspan="2">标题</td></tr></table>'), null);
});

test('do not silently flatten merged or nested tables; fall back to plain paste on failure', () => {
  assert.equal(convert('<table><tr><td colspan="2">合并</td></tr></table>', '原始数据'), null);
  assert.equal(convert('<table><tr><td><table></table></td></tr></table>', '原始数据'), null);
  const wide = '<tr>' + '<td>x</td>'.repeat(101) + '</tr>';
  assert.equal(convert(`<table>${wide}${'<tr><td>1</td></tr>'.repeat(99)}</table>`, '大表格'), null);
  assert.equal(convert('<b>' + 'x'.repeat(1024 * 1024) + '</b>', '长文本'), null);
  assert.equal(markdownPaste({ getData() { throw new Error('denied'); } }), null);
});

test('untrusted HTML becomes inert text, never creates a DOM or retains remote image markup', () => {
  const html = '<style>hidden</style><script>throw 0</script><iframe src="https://example.org/"></iframe>' +
    '<img onerror="alert(1)" src="https://example.org/a"><h2 onclick="alert(1)">示例</h2>' +
    '<p><a href="java&#x73;cript:alert(1)">A</a> <a href="file:///bad">B</a></p>';
  assert.equal(convert(html, '示例 A B'), '## 示例\n\nA B');
  assert.equal(convert('<img src="https://example.org/a">', '替代文本'), null);
});

test('use screenshot bytes only when the clipboard has no Markdown, table or plain text', async () => {
  const files = [new File(['PNG'], '截图.png', { type: 'image/png' })];
  const get = formats => clipboardAssets({ ...clipboard(formats), files });
  for (const formats of [{ 'text/markdown': '# x' }, { 'text/html': '<table><tr><td>a</td></tr></table>' },
    { 'text/plain': '复制' }, { 'text/tab-separated-values': 'a\tb' }]) assert.deepEqual(get(formats), []);
  const { text, assets } = prepareAssets(get({ 'text/html': '<img src="file:///not-used">' }));
  assert.equal(text, `![截图.png](assets/${assets[0].name})`);
  assert.equal(await assets[0].blob.text(), 'PNG');
});
