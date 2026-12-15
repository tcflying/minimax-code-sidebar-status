// Verify placement, deduplicated session counts, subagents and visibility.
//
//   node verify-summary.mjs [port]
import { listTargets, CdpSession } from '../src/lib/cdp.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 截图输出到仓库内 logs/shots（.gitignore 已忽略 logs/），不写死任何绝对路径。
const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'logs', 'shots');

const port = Number(process.argv[2] || 9331);
const targets = await listTargets(port);
const page = targets.find(
  (t) => t.type === 'page' && /^app:\/\/\.\/archon(?:[/#?]|$)/i.test(t.url || '')
);
if (!page) { console.error('no archon target'); process.exit(1); }

const s = await CdpSession.connect(page.webSocketDebuggerUrl);
await s.send('Runtime.enable').catch(() => {});

const r = await s.evaluate(`(() => {
  const bar = document.getElementById('mmx-running-summary');
  if (!bar) return { exists: false, ok: false, reason: 'bar not found' };
  const anchor = document.getElementById('mmx-super-pins') || document.querySelector('[data-pinned-section]');
  const placed = !!anchor && bar.nextSibling === anchor && document.querySelectorAll('#mmx-running-summary').length === 1;
  const sessions = new Map();
  for (const dot of document.querySelectorAll('[data-mmx-dot][data-mmx-bucket]')) {
    const id = dot.closest('[data-session-id]')?.getAttribute('data-session-id');
    if (id && !sessions.has(id)) sessions.set(id, dot.getAttribute('data-mmx-bucket'));
  }
  const count = bucket => [...sessions.values()].filter(value => value === bucket).length;
  const paintedRunning = count('running');
  const paintedWaiting = count('waiting');
  const read = segment => {
    const text = segment?.querySelector('b')?.textContent.trim();
    return /^[0-9]+$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : null;
  };
  const wait = bar.querySelector('[data-mmx-wait]');
  const agents = bar.querySelector('[data-mmx-subagents]');
  const shown = read(bar), waiting = read(wait), runningSubagents = read(agents);
  const countMatches = shown === paintedRunning && waiting === paintedWaiting && runningSubagents !== null;
  const cs = getComputedStyle(bar);
  const br = bar.getBoundingClientRect();
  const visible = cs.display !== 'none' && br.height > 0;
  const empty = !paintedRunning && !paintedWaiting && !runningSubagents;
  const emptyFlag = bar.getAttribute('data-mmx-empty');
  const visibilityMatches = visible === !empty && emptyFlag === (empty ? '1' : '0')
    && !!wait && (getComputedStyle(wait).display !== 'none') === (paintedWaiting > 0)
    && !!agents && (empty || getComputedStyle(agents).display !== 'none');
  return {
    exists: true, ok: placed && countMatches && visibilityMatches, placed,
    text: bar.textContent.trim(), shown, paintedRunning, waiting, paintedWaiting, runningSubagents,
    countMatches, visibilityMatches, visible, display: cs.display, emptyFlag,
    height: Math.round(br.height), width: Math.round(br.width), bg: cs.backgroundColor,
  };
})()`);

console.log('=== 汇总条实测 ===');
console.log(JSON.stringify(r, null, 2));
console.log(r.ok ? '\nPASS 汇总条位置、计数和显示正确' : '\nFAIL 汇总条检查未通过');

// screenshot
try {
  const m = await s.send('Page.getLayoutMetrics');
  const css = m.cssContentSize || m.contentSize;
  const w = Math.min(560, Math.max(360, Math.round(css.width * 0.34)));
  const shot = await s.send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: 0, y: 0, width: w, height: Math.min(900, Math.round(css.height)), scale: 1 },
  });
  const p = path.join(outDir, 'sidebar-summary-bar.png');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(p, Buffer.from(shot.data, 'base64'));
  console.log('截图: ' + p);
} catch (e) {
  console.log('截图失败: ' + e.message);
}
s.close();
