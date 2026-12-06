// mmx-status :: test-pinned-steady-promote.mjs
//
// 用户 2026-10-30 新规则：「运行中的置顶会话持续上浮到锁顶之后」。
//
// WHAT THIS FILE IS
//   It drives the SHIPPED code sliced out of lib/page-script.mjs (the 到最顶 /
//   上浮 segment: topmostLockSlot / promoteRuntime / hostCallTake /
//   pinnedPromoteTick / promoteSteadyPass) against a fake capability and a fake
//   host order array. No CDP, no GUI, no real process, no database, no network:
//   the verdict is always the resulting ORDER -- what the user would actually
//   see -- plus the shipped counters.
//
// WHY A FAKE CAPABILITY IS ENOUGH
//   pinnedPromoteTick(cap, status) takes the capability as an argument, exactly
//   like apply() hands it the one it resolved this pass. The fake below is the
//   same shape the shipped code proves in topmostCapability(): { source, order,
//   fn, probe }. Everything the corrector DECIDES comes from those four fields,
//   so driving them drives the real decision.
//
// SECTIONS
//   1. 无锁：单个 running 置顶会话上浮到 raw[0]
//   2. 有锁：running 置顶会话上浮到 raw[1]，锁留在 raw[0]
//   3. 有锁：两个 running 分别上浮到 raw[1] 与 raw[2]（一趟只写一次）
//   4. 锁顶不在 raw[0]：零写（沿用 blocked 语义）
//   5. 没有 running：零写
//   6. 已经在目标位：零写（steadySkipped）
//   7. --no-reorder：整条路径零写
//   8. 连续纠正失败 3 次：稳态停写并记 exhausted
//   9. 上升沿照旧：新起跑的那一趟仍然立刻补写，稳态不抢它的位置
//  10. 可观测性：四个新计数进 api.topmost().pinnedPromote
//
//   node test-pinned-steady-promote.mjs

import fs from 'node:fs';
import { makeDom } from './testlib/fake-dom.mjs';

let pass = 0;
let fail = 0;
function check(name, ok, extra = '') {
  if (ok) {
    pass++;
    console.log(`  PASS  ${name}${extra ? ' :: ' + extra : ''}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${extra ? ' :: ' + extra : ''}`);
  }
}

const pageSrc = fs.readFileSync(new URL('./lib/page-script.mjs', import.meta.url), 'utf8');
function sliceBlock(startAnchor, endAnchor) {
  const a = pageSrc.indexOf(startAnchor);
  const b = pageSrc.indexOf(endAnchor);
  if (a < 0 || b < 0 || b <= a) {
    throw new Error(`cannot slice page-script.mjs between "${startAnchor}" and "${endAnchor}"`);
  }
  return pageSrc.slice(a, b);
}
// The same slice the shipped menu suite uses: the 到最顶 / 上浮 segment, which
// carries the shared gate, the lock slot rules and the promote corrector.
const BLOCK = sliceBlock(
  "  var TOPMOST_LABEL = '到最顶';",
  '  var handler = function () { scheduleApply(); };'
);

// ---------------------------------------------------------------------------
// Fake capability / fake host.
//
// The host order array is the host's OWN array: the fake fn() moves the entry to
// the requested insert index and resolves, exactly like the shipped
// updatePinnedRefs + setPinnedItemsOrder + pinSession chain. `fail: true` is the
// "host accepted the call but never moved anything" case -- the one the budget
// exists for.
// ---------------------------------------------------------------------------
function makeCap(orderIds, opts = {}) {
  const cap = {
    available: true,
    source: opts.source || 'local',
    order: orderIds.map((x) => (typeof x === 'object' ? x : { type: 'session', id: x })),
    calls: [],
    readOnly: new Set(opts.readOnly || []),
    fail: !!opts.fail,
    fn(id, pinned, slot) {
      cap.calls.push([id, pinned, slot]);
      if (cap.fail) return Promise.resolve();
      const without = cap.order.filter((r) => !(r.type === 'session' && String(r.id) === String(id)));
      const at = Math.max(0, Math.min(without.length, slot === undefined ? without.length : slot));
      without.splice(at, 0, { type: 'session', id });
      cap.order = without;
      return Promise.resolve();
    },
    probe(id) { return cap.readOnly.has(id); },
  };
  return cap;
}
const ids = (cap) => cap.order.map((r) => r.id).join(',');
const rawIds = (cap) => cap.order.map((r) => `${r.type}:${r.id}`).join(',');

function makePage(cfgOverrides = {}) {
  const dom = makeDom();
  const win = { setTimeout: () => 0, clearTimeout: () => {} };
  const cfg = Object.assign({ reorder: true }, cfgOverrides);
  const factory = new Function('window', 'document', 'cfg',
    'var disposed = false;\n' + BLOCK +
    '\nreturn {' +
    '  promoteTick: function (cap, status, activeMeta) { return pinnedPromoteTick(cap, status, activeMeta); },' +
    '  autoTick: function (cap) { return topmostAutoTopTick(cap); },' +
    '  autoState: autoTopState,' +
    '  promoteState: promoteState,' +
    '  lockView: topmostLockView,' +
    '  reorderAllowed: function () { return promoteReorderAllowed(); },' +
    '  setDisposed: function (v) { disposed = v; } };');
  const api = factory(win, dom.document, cfg);
  return { dom, window: win, cfg, api };
}

const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
// One pass of the shipped promote tick, fed exactly what apply() computes: the
// daemon's db.snapshot() output, which exports only buckets that are NOT idle.
const tick = async (p, cap, status, activeMeta) => { p.api.promoteTick(cap, status || {}, activeMeta); await flush(); };
// Arm the two-pass baseline: pass one is the settle miss, pass two records the
// first trusted (member, running) pair set. Both passes are read-only.
const arm = async (p, cap, status, activeMeta) => { await tick(p, cap, status || {}, activeMeta); await tick(p, cap, status || {}, activeMeta); };

// ---------------------------------------------------------------------------
console.log(`\n=== 0. 出厂代码切片 ===`);
{
  let ok = true;
  try { new Function('window', 'document', 'cfg', 'var disposed = false;\n' + BLOCK); } catch (e) { ok = false; }
  check('切片语法合法', ok, `${BLOCK.length} chars`);
  check('上浮这一段在出厂里', /function pinnedPromoteTick\(/.test(BLOCK));
  check('稳态这一段在出厂里', /function promoteSteadyPass\(/.test(BLOCK));
  check('稳态有自己���待办（不复用 promotePending）',
    /var steadyPending = null;/.test(BLOCK) && /var promotePending = null;/.test(BLOCK));
}

// ---------------------------------------------------------------------------
console.log('\n=== 1. 无锁：单个 running 置顶会话上浮到 raw[0] ===');
{
  const p = makePage();
  const cap = makeCap(['mvs_a', 'mvs_b']);
  // The running state is established IN the baseline, so there is NO rising edge
  // here: this is the steady correction on its own.
  await arm(p, cap, { mvs_b: 'running' });
  check('1.0 前置：基线已立起来，还没有一次宿主写',
    cap.calls.length === 0 && p.api.promoteState.calls === 0,
    `calls=${cap.calls.length}`);
  await tick(p, cap, { mvs_b: 'running' });
  check('1.1 running 的那一个上浮到 raw[0]',
    rawIds(cap) === 'session:mvs_b,session:mvs_a',
    rawIds(cap));
  check('1.1 走的是宿主那一个三参回调，落点 0',
    JSON.stringify(cap.calls) === JSON.stringify([['mvs_b', true, 0]]),
    JSON.stringify(cap.calls));
  check('1.1 稳态计数：写了 1 次',
    p.api.promoteState.steadyMoves === 1, `steadyMoves=${p.api.promoteState.steadyMoves}`);
  // The next pass must be quiet: the group is already where it belongs. The
  // shipped discipline is "连续两趟 order 一致才允许动作", so our own write costs
  // one read-only settle pass before the next verdict.
  await tick(p, cap, { mvs_b: 'running' });          // settle miss (the order just changed)
  await tick(p, cap, { mvs_b: 'running' });          // now it can judge
  check('1.2 已经在目标位就不再写（稳态跳过）',
    cap.calls.length === 1 && p.api.promoteState.steadyMoves === 1
    && p.api.promoteState.steadySkipped >= 1,
    `calls=${cap.calls.length} steadySkipped=${p.api.promoteState.steadySkipped}`);
}

// ---------------------------------------------------------------------------
console.log('\n=== 2. 有锁：running 置顶会话上浮到 raw[1] ===');
{
  const p = makePage();
  const cap = makeCap(['mvs_a', 'mvs_b', 'mvs_c']);
  p.api.lockView.id = 'mvs_a';                       // the lock intent, sitting at raw[0]
  await arm(p, cap, { mvs_c: 'running' });
  await tick(p, cap, { mvs_c: 'running' });
  check('2.1 锁留在 raw[0]，running 的那一个落在 raw[1]',
    rawIds(cap) === 'session:mvs_a,session:mvs_c,session:mvs_b',
    rawIds(cap));
  check('2.1 落点是 1（有锁时锁顶后面那一位）',
    JSON.stringify(cap.calls) === JSON.stringify([['mvs_c', true, 1]]),
    JSON.stringify(cap.calls));
  check('2.2 锁顶自己永不当候选（它没有出现在写点里）',
    !cap.calls.some((c) => c[0] === 'mvs_a'), JSON.stringify(cap.calls));
}

// ---------------------------------------------------------------------------
console.log('\n=== 3. 有锁：两个 running 分别到 raw[1] 与 raw[2] ===');
{
  const p = makePage();
  // a = lock (raw[0]), x = idle, b and c = running.
  const cap = makeCap(['mvs_a', 'mvs_x', 'mvs_b', 'mvs_c']);
  p.api.lockView.id = 'mvs_a';
  await arm(p, cap, { mvs_b: 'running', mvs_c: 'running' });
  await tick(p, cap, { mvs_b: 'running', mvs_c: 'running' });
  check('3.1 第一趟只写一次（第一个 running 到 raw[1]）',
    cap.calls.length === 1 && JSON.stringify(cap.calls[0]) === JSON.stringify(['mvs_b', true, 1]),
    JSON.stringify(cap.calls));
  check('3.1 第一趟之后：b 在 raw[1]，c 还差一位',
    rawIds(cap) === 'session:mvs_a,session:mvs_b,session:mvs_x,session:mvs_c',
    rawIds(cap));
  await tick(p, cap, { mvs_b: 'running', mvs_c: 'running' });          // settle miss
  await tick(p, cap, { mvs_b: 'running', mvs_c: 'running' });          // second running to raw[2]
  check('3.2 第二趟又只写一次（第二个 running 到 raw[2]）',
    cap.calls.length === 2 && JSON.stringify(cap.calls[1]) === JSON.stringify(['mvs_c', true, 2]),
    JSON.stringify(cap.calls));
  check('3.2 两个 running 分别占 raw[1] 与 raw[2]，其余保持原相对顺序',
    rawIds(cap) === 'session:mvs_a,session:mvs_b,session:mvs_c,session:mvs_x',
    rawIds(cap));
  check('3.2 一趟最多一次宿主写（稳态计数 = 写次数 = 2）',
    p.api.promoteState.steadyMoves === 2, `steadyMoves=${p.api.promoteState.steadyMoves}`);
  await tick(p, cap, { mvs_b: 'running', mvs_c: 'running' });          // settle miss
  await tick(p, cap, { mvs_b: 'running', mvs_c: 'running' });          // now it can judge
  check('3.3 已经在目标位就不再写',
    cap.calls.length === 2 && p.api.promoteState.steadySkipped >= 1,
    `calls=${cap.calls.length} steadySkipped=${p.api.promoteState.steadySkipped}`);
}

// ---------------------------------------------------------------------------
console.log('\n=== 4. 锁顶不在 raw[0]：零写 ===');
{
  const p = makePage();
  const cap = makeCap(['mvs_a', 'mvs_b', 'mvs_c']);
  p.api.lockView.id = 'mvs_c';                       // the lock is NOT at raw[0]
  await arm(p, cap, { mvs_b: 'running' });
  await tick(p, cap, { mvs_b: 'running' });
  await tick(p, cap, { mvs_b: 'running' });
  check('4.1 锁顶证不出在 raw[0] 时零写（不猜落点）',
    cap.calls.length === 0, `calls=${JSON.stringify(cap.calls)}`);
  check('4.1 顺序一个字节没变',
    rawIds(cap) === 'session:mvs_a,session:mvs_b,session:mvs_c', rawIds(cap));
  check('4.1 落点不可证被记下来（steadyBlocked）',
    p.api.promoteState.steadyBlocked >= 1, `steadyBlocked=${p.api.promoteState.steadyBlocked}`);
}

// ---------------------------------------------------------------------------
console.log('\n=== 5. 没有 running：零写 ===');
{
  const p = makePage();
  const cap = makeCap(['mvs_a', 'mvs_b', 'mvs_c']);
  await arm(p, cap, {});
  await tick(p, cap, {});
  await tick(p, cap, {});
  check('5.1 没有任何 running 的置顶会话时零写',
    cap.calls.length === 0 && p.api.promoteState.steadyMoves === 0,
    `calls=${cap.calls.length} steadyMoves=${p.api.promoteState.steadyMoves}`);
  check('5.1 顺序一个字节没变',
    rawIds(cap) === 'session:mvs_a,session:mvs_b,session:mvs_c', rawIds(cap));
}

// ---------------------------------------------------------------------------
console.log('\n=== 6. 已经在目标位：零写 ===');
{
  const p = makePage();
  const cap = makeCap(['mvs_b', 'mvs_a']);           // the running one is already at raw[0]
  await arm(p, cap, { mvs_b: 'running' });
  await tick(p, cap, { mvs_b: 'running' });
  check('6.1 已在目标位时零写',
    cap.calls.length === 0 && p.api.promoteState.steadyMoves === 0,
    `calls=${cap.calls.length} steadyMoves=${p.api.promoteState.steadyMoves}`);
  check('6.1 记成 steadySkipped（已在位跳过）',
    p.api.promoteState.steadySkipped >= 1, `steadySkipped=${p.api.promoteState.steadySkipped}`);
}

// ---------------------------------------------------------------------------
console.log('\n=== 7. --no-reorder：关掉 applyReorder 与稳态上浮 ===');
{
  // 口径要说准：--no-reorder（cfg.reorder === false）关的是 applyReorder（列表内部
  // 的搬移）与【稳态上浮】这条新特性；上升沿（新起跑的那一项补写）与 auto 段
  // （新置顶补到最顶）是另外两条特性，它们本来就独立于 reorder 运行，HEAD 也
  // 如此。本节断言的就是这个口径，不去断言 auto 段在 reorder=false 时零写。
  const p = makePage();
  const cap = makeCap(['mvs_a', 'mvs_b']);
  p.cfg.reorder = false;
  check('7.1 cfg.reorder === false 时稳态这一段的开关是关的',
    p.api.reorderAllowed() === false, `allowed=${p.api.reorderAllowed()}`);
  // 这一趟稳态本来会写：running 的 b 在 raw[1]，目标是 raw[0]。
  await arm(p, cap, { mvs_b: 'running' });
  await tick(p, cap, { mvs_b: 'running' });
  check('7.2 --no-reorder 时稳态上浮零写（它本身是一种重排）',
    cap.calls.length === 0 && p.api.promoteState.steadyMoves === 0,
    `calls=${JSON.stringify(cap.calls)} steadyMoves=${p.api.promoteState.steadyMoves}`);
  check('7.2 顺序一个字节没变',
    rawIds(cap) === 'session:mvs_a,session:mvs_b', rawIds(cap));
  // 对照：同一个场景，开着的时候稳态会写（零写不是假绿）。
  const p2 = makePage();
  const cap2 = makeCap(['mvs_a', 'mvs_b']);
  await arm(p2, cap2, { mvs_b: 'running' });
  await tick(p2, cap2, { mvs_b: 'running' });
  check('7.3 对照：开关开着时稳态上浮会写',
    cap2.calls.length === 1 && p2.api.promoteState.steadyMoves === 1,
    `calls=${JSON.stringify(cap2.calls)} steadyMoves=${p2.api.promoteState.steadyMoves}`);
}
{
  // --no-reorder 不关 auto 段（新置顶补到最顶）：那是另一条特性，HEAD 也如此。
  const p = makePage();
  p.cfg.reorder = false;
  const cap = makeCap(['mvs_a', 'mvs_b']);
  await p.api.autoTick(cap); await flush();          // settle miss
  await p.api.autoTick(cap); await flush();          // auto 段的基线
  cap.order = cap.order.concat([{ type: 'session', id: 'mvs_c' }]);   // 用户自己新置顶 c
  await p.api.autoTick(cap); await flush();          // 变化那一趟：只稳定基线
  await p.api.autoTick(cap); await flush();          // 决定趟：把 c 补到 raw[0]
  check('7.4 --no-reorder 不关 auto 段（新置顶补到最顶是另一条特性）',
    cap.calls.length === 1 && JSON.stringify(cap.calls[0]) === JSON.stringify(['mvs_c', true, 0]),
    `calls=${JSON.stringify(cap.calls)}`);
}

// ---------------------------------------------------------------------------
console.log('\n=== 8. 连续纠正失败 3 次：稳态停写并记 exhausted ===');
{
  const p = makePage();
  // The host accepts the call but never moves the order: the "resolve 了但顺序
  // 没动" case, which is exactly what the budget exists for.
  const cap = makeCap(['mvs_a', 'mvs_b'], { fail: true });
  await arm(p, cap, { mvs_b: 'running' });
  const max = 3;
  for (let i = 0; i < max + 4; i++) {
    const before = cap.calls.length;
    await tick(p, cap, { mvs_b: 'running' });
    check(`8.0 第 ${i + 1} 趟最多一次宿主写`,
      cap.calls.length - before <= 1,
      `calls=${cap.calls.length} (+${cap.calls.length - before})`);
  }
  check('8.1 同一个 id 的纠正次数有界（连续失败 3 次后停手）',
    cap.calls.length === max, `calls=${cap.calls.length} max=${max}`);
  check('8.1 停手被记成 steadyExhausted',
    p.api.promoteState.steadyExhausted >= 1,
    `steadyExhausted=${p.api.promoteState.steadyExhausted}`);
  check('8.1 稳态自己的失败计数是 3',
    p.api.promoteState.steadyFailed === max,
    `steadyFailed=${p.api.promoteState.steadyFailed}`);
  check('8.2 稳态的失败不污染上升沿的 failed（26.10 钉死了它）',
    p.api.promoteState.failed === 0, `failed=${p.api.promoteState.failed}`);
  const after = cap.calls.length;
  await tick(p, cap, { mvs_b: 'running' });
  await tick(p, cap, { mvs_b: 'running' });
  check('8.3 耗尽之后彻底停写（不是每趟重试一次）',
    cap.calls.length === after, `calls=${cap.calls.length} (was ${after})`);
}

// ---------------------------------------------------------------------------
console.log('\n=== 9. 上升沿照旧：新起跑的那一趟仍然立刻补写 ===');
{
  const p = makePage();
  const cap = makeCap(['mvs_a', 'mvs_b', 'mvs_c']);
  await arm(p, cap, {});                             // baseline: everything idle
  await tick(p, cap, { mvs_c: 'running' });           // c starts talking
  check('9.1 新起跑的那一个立刻补写一次（三参，落点 0）',
    cap.calls.length === 1 && JSON.stringify(cap.calls[0]) === JSON.stringify(['mvs_c', true, 0]),
    JSON.stringify(cap.calls));
  check('9.1 那是上升沿写的，不是稳态（稳态计数仍是 0）',
    p.api.promoteState.calls === 1 && p.api.promoteState.steadyMoves === 0,
    `promoteCalls=${p.api.promoteState.calls} steadyMoves=${p.api.promoteState.steadyMoves}`);
  await tick(p, cap, { mvs_c: 'running' });
  check('9.2 落位之后不再写（一次状态变化最多一次调用）',
    cap.calls.length === 1 && p.api.promoteState.steadyMoves === 0,
    `calls=${cap.calls.length} steadyMoves=${p.api.promoteState.steadyMoves}`);
}

// ---------------------------------------------------------------------------
console.log('\n=== 11. 一趟最多一次宿主写：上升沿与稳态同时想写 ===');
{
  // p = idle, q = running（不在目标位），r = 刚刚起跑。
  //   上升沿要写 r 到 raw[0]（新起跑的那一项立刻落位）；
  //   稳态要写 q 到 raw[0]（running 组该占的头一位）。
  // 两个纠正器在同一趟都想写同一类位置：只有一次能发生。
  const p = makePage();
  const cap = makeCap(['mvs_p', 'mvs_q', 'mvs_r']);
  await arm(p, cap, { mvs_q: 'running' });
  const before = cap.calls.length;
  await tick(p, cap, { mvs_q: 'running', mvs_r: 'running' });
  check('11.1 那一趟只发生了一次宿主写（两段没有各写一次）',
    cap.calls.length - before === 1,
    `calls=${JSON.stringify(cap.calls)}`);
  check('11.1 写出去的是上升沿那一个（它优先）',
    JSON.stringify(cap.calls[cap.calls.length - 1]) === JSON.stringify(['mvs_r', true, 0]),
    JSON.stringify(cap.calls));
  let maxPerPass = 0;
  for (let i = 0; i < 4; i++) {
    const b = cap.calls.length;
    await tick(p, cap, { mvs_q: 'running', mvs_r: 'running' });
    const n = cap.calls.length - b;
    if (n > maxPerPass) maxPerPass = n;
  }
  check('11.2 后面几趟每一趟最多一次宿主写',
    maxPerPass <= 1, `maxPerPass=${maxPerPass} calls=${JSON.stringify(cap.calls)}`);
  check('11.2 稳态这一趟也补上了 q（running 组按宿主当前相对顺序占住目标位）',
    rawIds(cap) === 'session:mvs_r,session:mvs_q,session:mvs_p'
    && cap.calls.some((c) => c[0] === 'mvs_q' && c[2] === 1),
    rawIds(cap) + ' calls=' + JSON.stringify(cap.calls));
}

// ---------------------------------------------------------------------------
console.log('\n=== 12. 回归：新置顶项占着最顶时，稳态上浮照样纠正 ===');
{
  // 2026-10-30 复核 F1：曾经有一条"让位给新置顶项"的规则，而 autoTopState.lastId
  // 全文件不清空，于是用户一旦新置顶，稳态上浮被永久废掉（在跑的行再也回不了位）。
  // 现在那条规则整个删掉了：稳态一律按目标位纠正，不看"谁刚被放到这儿"。
  const p = makePage();
  const cap = makeCap(['mvs_a', 'mvs_b']);
  // 先把稳态的基线立起来（常态）：b 已经在跑，b 的目标位是 raw[0]。
  await arm(p, cap, { mvs_b: 'running' });
  // 让 auto 段（新置顶补到最顶）真的动一次：用户置顶 c，auto 把它放到 raw[0]。
  await p.api.autoTick(cap); await flush();          // settle miss
  await p.api.autoTick(cap); await flush();          // auto 段的基线
  cap.order = cap.order.concat([{ type: 'session', id: 'mvs_c' }]);
  await p.api.autoTick(cap); await flush();          // 变化那一趟：只稳定基线
  await p.api.autoTick(cap); await flush();          // 决定趟：把 c 补到 raw[0]
  check('12.0 前置：auto 段把新置顶的 c 放到了 raw[0]',
    rawIds(cap) === 'session:mvs_c,session:mvs_a,session:mvs_b', rawIds(cap));
  check('12.0 前置：auto 段确实动过手（lastId 记着 c）',
    p.api.autoState.lastId === 'mvs_c', `lastId=${p.api.autoState.lastId}`);
  // 数几拍之后，在跑的 b 落到目标位。
  let passes = 0;
  while (passes < 5 && rawIds(cap) !== 'session:mvs_b,session:mvs_c,session:mvs_a') {
    passes++;
    await tick(p, cap, { mvs_b: 'running' });
  }
  check('12.1 在跑的行照样落到目标位（没有"让位给新置顶项"这条规则）',
    rawIds(cap) === 'session:mvs_b,session:mvs_c,session:mvs_a', rawIds(cap));
  check('12.1 两拍之内落地（第一拍是既有的"连续两趟 order 一致"防抖拍）',
    passes <= 2, `passes=${passes}`);
  check('12.1 那一次是稳态写的',
    p.api.promoteState.steadyMoves === 1
    && JSON.stringify(cap.calls[cap.calls.length - 1]) === JSON.stringify(['mvs_b', true, 0]),
    `steadyMoves=${p.api.promoteState.steadyMoves} calls=${JSON.stringify(cap.calls)}`);
}

// ---------------------------------------------------------------------------
console.log('\n=== 10. 可观测性：四个新计数进 api.topmost().pinnedPromote ===');
{
  const m = pageSrc.match(/pinnedPromote: \{[\s\S]*?\n        \},/);
  check('10.1 pinnedPromote 那一段还在', !!m, m ? '' : '(没找到)');
  if (m) {
    for (const f of ['steadyMoves', 'steadySkipped', 'steadyBlocked', 'steadyExhausted']) {
      check(`10.1 ${f} 是新增字段（既有字段名一个没改）`,
        m[0].includes(`${f}: promoteState.${f}`), '');
    }
    check('10.1 既有字段名一个都没被改掉',
      ['passes: promoteState.passes', 'calls: promoteState.calls', 'budgetMax: TOPMOST_PROMOTE_MAX',
        'lastReason: promoteState.lastReason'].every((s) => m[0].includes(s)), '');
  }
  // The four counters live on the shipped state object the offline suites read.
  const p = makePage();
  check('10.2 稳态计数器住在出厂的状态对象上',
    ['steadyMoves', 'steadySkipped', 'steadyBlocked', 'steadyExhausted']
      .every((f) => typeof p.api.promoteState[f] === 'number'),
    JSON.stringify({
      steadyMoves: p.api.promoteState.steadyMoves,
      steadySkipped: p.api.promoteState.steadySkipped,
      steadyBlocked: p.api.promoteState.steadyBlocked,
      steadyExhausted: p.api.promoteState.steadyExhausted,
    }));
}

// ---------------------------------------------------------------------------
console.log('\n=== 13. active metadata：running 组按 activeRunningSequence 排序 ===');
{
  // 新接线：daemon 下发活跃运行记录（id, sequence, sinceMs, sortable）作第三参。
  // 接了才按序列排 running 组；证不出位置的 running 成员 fail-closed 零写。
  const p = makePage();
  const cap = makeCap(['mvs_lock', 'mvs_q', 'mvs_r']);
  p.api.lockView.id = 'mvs_lock';   // 锁顶在 raw[0]，running 目标位从 raw[1] 起
  const status = { mvs_q: 'running', mvs_r: 'running' };
  const activeMeta = [
    { id: 'mvs_q', activeRunningSequence: 10, activeRunningSinceMs: 1000, sortable: true },
    { id: 'mvs_r', activeRunningSequence: 11, activeRunningSinceMs: 2000, sortable: true },
  ];
  await arm(p, cap, status, activeMeta);
  await tick(p, cap, status, activeMeta);   // 稳态趟：序列排序 + r 上浮到 slot1
  check('13.1 r（seq 11 更新）上浮到 slot1，q（seq 10）落到 slot2',
    rawIds(cap) === 'session:mvs_lock,session:mvs_r,session:mvs_q', rawIds(cap));
  check('13.1 唯一一次宿主写是 r->slot1（q 随之隐式到位）',
    JSON.stringify(cap.calls) === JSON.stringify([['mvs_r', true, 1]]),
    JSON.stringify(cap.calls));
  // 再次同状态：settle miss + 判定趟，不新增调用。
  await tick(p, cap, status, activeMeta);
  await tick(p, cap, status, activeMeta);
  check('13.2 再次同状态不新增调用',
    cap.calls.length === 1, `calls=${cap.calls.length} ${JSON.stringify(cap.calls)}`);
}

// ---------------------------------------------------------------------------
console.log('\n=== 14. active metadata：stale sortable=false 成员被排除、不阻断可排序成员 ===');
{
  const p = makePage();
  const cap = makeCap(['mvs_lock', 'mvs_q', 'mvs_r']);
  p.api.lockView.id = 'mvs_lock';
  const status = { mvs_q: 'running', mvs_r: 'running' };
  // r 是 stale（sortable: false），应被排除且不阻断 q 排序
  const activeMetaStale = [
    { id: 'mvs_q', activeRunningSequence: 10, activeRunningSinceMs: 1000, sortable: true },
    { id: 'mvs_r', activeRunningSequence: null, activeRunningSinceMs: null, sortable: false },
  ];
  await arm(p, cap, status, activeMetaStale);
  await tick(p, cap, status, activeMetaStale);   // 稳态趟：只有 q 可排序，无竞争无需写
  check('14.1 r stale 被排除，q 单独可排序无竞争 -> 零宿主写（steadySkipped）',
    rawIds(cap) === 'session:mvs_lock,session:mvs_q,session:mvs_r', rawIds(cap));
  check('14.1 r stale 不阻断，无需 fail-closed',
    cap.calls.length === 0, `calls=${cap.calls.length} ${JSON.stringify(cap.calls)}`);
  check('14.1 原因是 steady-already-in-place（非 blocked）',
    p.api.promoteState.steadyLastReason === 'steady-already-in-place',
    p.api.promoteState.steadyLastReason);
}

// ---------------------------------------------------------------------------
console.log('\n=== 14b. active metadata：running 成员缺失记录 -> fail-closed 零写 ===');
{
  const p = makePage();
  const cap = makeCap(['mvs_lock', 'mvs_q', 'mvs_r']);
  p.api.lockView.id = 'mvs_lock';
  const status = { mvs_q: 'running', mvs_r: 'running' };
  // r 完全缺失 activeMeta 记录 -> fail-closed
  const activeMetaMissing = [
    { id: 'mvs_q', activeRunningSequence: 10, activeRunningSinceMs: 1000, sortable: true },
    // mvs_r 无记录
  ];
  await arm(p, cap, status, activeMetaMissing);
  await tick(p, cap, status, activeMetaMissing);
  await tick(p, cap, status, activeMetaMissing);
  await tick(p, cap, status, activeMetaMissing);
  check('14b.1 r 缺记录：顺序保持原样（fail-closed）',
    rawIds(cap) === 'session:mvs_lock,session:mvs_q,session:mvs_r', rawIds(cap));
  check('14b.1 r 缺记录：零宿主写',
    cap.calls.length === 0, `calls=${cap.calls.length} ${JSON.stringify(cap.calls)}`);
  check('14b.1 停手原因是 active metadata 证不出这道门',
    p.api.promoteState.steadyLastReason === 'active-meta-unprovable',
    p.api.promoteState.steadyLastReason);
}

// ---------------------------------------------------------------------------
console.log('\n=== 15. active metadata：stale sortable=false 成员被排除、不阻断可排序成员 ===');
{
  const p = makePage();
  const cap = makeCap(['mvs_lock', 'mvs_q', 'mvs_r', 'mvs_s']);
  p.api.lockView.id = 'mvs_lock';   // 锁顶在 raw[0]，running 目标位从 raw[1] 起
  const status = { mvs_q: 'running', mvs_r: 'running', mvs_s: 'running' };
  // q 和 r 有效 sortable；s 是 stale（sortable: false），应被排除且不阻断
  const activeMeta = [
    { id: 'mvs_q', activeRunningSequence: 10, activeRunningSinceMs: 1000, sortable: true },
    { id: 'mvs_r', activeRunningSequence: 11, activeRunningSinceMs: 2000, sortable: true },
    { id: 'mvs_s', activeRunningSequence: null, activeRunningSinceMs: null, sortable: false },
  ];
  await arm(p, cap, status, activeMeta);
  await tick(p, cap, status, activeMeta);   // 稳态趟：序列排序 + r 上浮到 slot1
  check('15.1 r（seq 11）上浮到 slot1，q（seq 10）落到 slot2，s 不阻断',
    rawIds(cap) === 'session:mvs_lock,session:mvs_r,session:mvs_q,session:mvs_s', rawIds(cap));
  check('15.1 唯一一次宿主写是 r->slot1（q 随之隐式到位）',
    JSON.stringify(cap.calls) === JSON.stringify([['mvs_r', true, 1]]),
    JSON.stringify(cap.calls));
  // 再次同状态：settle miss + 判定趟，不新增调用。
  await tick(p, cap, status, activeMeta);
  await tick(p, cap, status, activeMeta);
  check('15.2 再次同状态不新增调用',
    cap.calls.length === 1, `calls=${cap.calls.length} ${JSON.stringify(cap.calls)}`);
}

console.log(`\npass=${pass} fail=${fail}`);
console.log(fail === 0 ? 'test-pinned-steady-promote: ALL GREEN' : 'test-pinned-steady-promote: FAILED');
process.exit(fail === 0 ? 0 : 1);
