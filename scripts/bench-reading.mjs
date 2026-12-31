// Headless initial preview, NOT WebView startup, paint or scrolling time.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

// Run each file in a fresh process so peak RSS is attributable to this sample.
const root = process.argv[2];
assert.ok(root, 'Pass the directory printed by npm run fixtures:reading');
if (!process.argv[3]) {
  console.log(`Node ${process.version}, ${process.platform}/${process.arch}, Viewer initial static render`);
  for (const name of ['01-note.md', '02-report.md', '03-mixed.md']) {
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), root, name], {
      env: { ...process.env, NODE_ENV: 'production' }, stdio: 'inherit',
    });
  }
} else {
  const name = process.argv[3];
  const content = readFileSync(join(root, name), 'utf8');
  const project = fileURLToPath(new URL('../', import.meta.url));
  const vite = await createServer({
    root: project, configFile: false, resolve: { alias: { '@': `${project}src` } },
    server: { middlewareMode: true, watch: null, hmr: false }, optimizeDeps: { noDiscovery: true },
  });
  try {
    const { Viewer } = await vite.ssrLoadModule('/src/components/Viewer.tsx');
    const { I18nProvider } = await vite.ssrLoadModule('/src/hooks/useI18n.tsx');
    const file = { name, abs: join(root, name), kind: 'markdown', content };
    const start = performance.now();
    const html = renderToStaticMarkup(createElement(I18nProvider, null, createElement(Viewer, {
      file, content, mode: 'preview', editable: true, documentId: 'benchmark', rootDir: root, locale: 'en',
    })));
    const ms = performance.now() - start;
    const pending = html.match(/data-preview-pending/g)?.length ?? 0;
    const tables = html.match(/<table\b/g)?.length ?? 0;
    assert.ok(html.includes('href="#user-content-end"') && html.includes('TIM1_CCR4'));
    if (!pending) assert.ok(html.includes('id="user-content-end"'));
    if (name === '03-mixed.md') assert.ok(pending > 0 && tables > 0 && tables < 10);
    console.log(`${name}: ${Math.round(ms)} ms, peak RSS ${Math.round(process.resourceUsage().maxRSS / 1024)} MiB, ${pending} deferred, ${tables} tables mounted`);
  } finally {
    await vite.close();
  }
}
