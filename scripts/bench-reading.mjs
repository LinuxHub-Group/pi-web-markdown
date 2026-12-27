// Supplemental headless baseline, NOT WebView startup, paint or scrolling time.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import { markdownPreviewRehypePlugins, markdownPreviewRemarkPlugins, markdownUrlTransform, normalizeDisplayMath } from '../src/lib/markdown.ts';

// Run each file in a fresh process so peak RSS is attributable to this sample.
const root = process.argv[2];
assert.ok(root, 'Pass the directory printed by npm run fixtures:reading');
if (!process.argv[3]) {
  console.log(`Node ${process.version}, ${process.platform}/${process.arch}, ReactMarkdown static render`);
  for (const name of ['01-note.md', '02-report.md', '03-mixed.md']) {
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), root, name], {
      env: { ...process.env, NODE_ENV: 'production' }, stdio: 'inherit',
    });
  }
} else {
  const name = process.argv[3];
  const text = readFileSync(join(root, name), 'utf8');
  const start = performance.now();
  const html = renderToStaticMarkup(createElement(ReactMarkdown, {
    remarkPlugins: markdownPreviewRemarkPlugins,
    rehypePlugins: markdownPreviewRehypePlugins,
    urlTransform: markdownUrlTransform,
    children: normalizeDisplayMath(text),
  }));
  const ms = performance.now() - start;
  assert.ok(html.includes('id="user-content-end"') && html.includes('TIM1_CCR4'));
  console.log(`${name}: ${Math.round(ms)} ms, peak RSS ${Math.round(process.resourceUsage().maxRSS / 1024)} MiB`);
}
