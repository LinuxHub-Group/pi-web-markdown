import assert from 'node:assert/strict';
import test from 'node:test';
import { insertEditorText, markdownPaste, pasteIntoEditor } from '../src/lib/markdown-paste.ts';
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

test('keep native plain paste for indented C, styling-only spans, ordinary tabs and files', () => {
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
  assert.equal(markdownPaste(clipboard({ 'text/tab-separated-values': 'a\tb\nc' })), null);
});

test('do not silently flatten merged or nested tables; let native paste handle failures', () => {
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

// These doubles check the edit contract, not actual WebView2 undo or IME behavior.
function simulate({ plain = false, readOnly = false, command = true } = {}) {
  let prevented = false;
  const calls = [];
  const changes = [];
  const editor = {
    value: '甲旧值乙', selectionStart: 1, selectionEnd: 3, readOnly,
    setRangeText(text, start, end, mode) {
      assert.equal(mode, 'end');
      this.value = this.value.slice(0, start) + text + this.value.slice(end);
      this.selectionStart = this.selectionEnd = start + text.length;
    },
    ownerDocument: { execCommand(...args) { calls.push(args); return command; } },
  };
  editor.ownerDocument.activeElement = editor;
  pasteIntoEditor({
    clipboardData: clipboard({ 'text/plain': '新', 'text/html': plain ? '' : '<b>新</b>' }),
    preventDefault() { prevented = true; },
  }, editor, (text) => changes.push(text));
  return { editor, prevented, calls, changes };
}

test('attach screenshot bytes in one selection edit but prefer Markdown, Excel or plain text over image flavors', () => {
  const files = [new File(['PNG'], '截图.png', { type: 'image/png' })];
  const get = formats => clipboardAssets({ ...clipboard(formats), files });
  for (const formats of [{ 'text/markdown': '# x' }, { 'text/html': '<table><tr><td>a</td></tr></table>' },
    { 'text/plain': '复制' }, { 'text/tab-separated-values': 'a\tb' }]) assert.deepEqual(get(formats), []);
  const { text, assets } = prepareAssets(get({ 'text/html': '<img src="file:///not-used">' }));
  assert.equal(text, `![截图.png](assets/${assets[0].name})`);
  const { editor, changes, calls } = simulate({ plain: true, command: false });
  insertEditorText(editor, text, value => changes.push(value));
  assert.deepEqual(changes, [`甲${text}乙`]);
  assert.deepEqual(calls, [['insertText', false, text]]);
  assert.equal(editor.selectionStart, 1 + text.length);
});

test('leave native edits alone on plain or read-only input', () => {
  for (const options of [{ plain: true }, { readOnly: true }]) {
    const result = simulate(options);
    assert.equal(result.prevented, false);
    assert.deepEqual(result.calls, []);
    assert.deepEqual(result.changes, []);
  }
});

test('converted paste issues a single native insert, not a second React edit', () => {
  const { prevented, calls, changes } = simulate();
  assert.equal(prevented, true);
  assert.deepEqual(calls, [['insertText', false, '**新**']]);
  assert.deepEqual(changes, []);
});

test('unsupported insertText uses selection fallback and syncs the draft once', () => {
  const { editor, prevented, changes } = simulate({ command: false });
  assert.equal(prevented, true);
  assert.deepEqual(changes, ['甲**新**乙']);
  assert.equal(editor.selectionStart, 6);
  assert.equal(editor.selectionEnd, 6);
});
