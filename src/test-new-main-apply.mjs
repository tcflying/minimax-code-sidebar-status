// mmx-status :: test-new-main-apply.mjs
//
// Offline behavioural tests for page-side new-main-session auto-pinning.
// Drives the SHIPPED code sliced out of lib/page-script.mjs (newMainSessionsAccept,
// newMainSessionsTick, newMainSessionsReceipt) against the shared fake DOM and a
// fake 3-arg/7-dep handlePinSession host. Verdicts read the host order and the
// receipt, never spy-call counts alone.
//
// No CDP, no GUI, no app launch, no database, no temp dir.

import fs from 'node:fs';
import { buildBootstrapExpression } from './lib/page-script.mjs';
import { createNewMainFeed } from './daemon.mjs';
import { makeDom, attachFiber, hookChain, fiber } from './testlib/fake-dom.mjs';

const GATE = '__mmxStatusHostGateV1';
const pageSrc = fs.readFileSync(new URL('./lib/page-script.mjs', import.meta.url), 'utf8');
function sliceBlock(startAnchor, endAnchor) {
  const a = pageSrc.indexOf(startAnchor);
  const b = pageSrc.indexOf(endAnchor);
  if (a < 0 || b < 0 || b <= a) {
    throw new Error('cannot slice page-script.mjs between "' + startAnchor + '" and "' + endAnchor + '"');
  }
  return pageSrc.slice(a, b);
}
const BLOCK = sliceBlock("  var TOPMOST_LABEL = '到最顶';", '  var handler = function () { scheduleApply(); };');

let pass = 0;
let fail = 0;
function check(name, ok, extra = '') {
  if (ok) {
    pass++;
    console.log('  PASS  ' + name + (extra ? ' :: ' + extra : ''));
  } else {
    fail++;
    console.log('  FAIL  ' + name + (extra ? ' :: ' + extra : ''));
  }
}

const T0 = 1700000000000;
const ref = (id) => ({ type: 'session', id });
const cloneOrder = (o) => o.map((r) => ({ ...r }));
const payload = (candidates, over = {}) => ({
  startedAtMs: T0,
  sequence: 1,
  available: true,
  observedAtMs: T0 + 5000,
  candidates,
  ...over,
});
const cand = (id, over = {}) => ({ id, createdAtMs: T0 + 100, ...over });
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

function makePage() {
  const dom = makeDom();
  const timers = new Map();
  let timerSeq = 0;
  const win = {
    setTimeout: (fn, ms) => { const id = ++timerSeq; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
  };
  win.MutationObserver = dom.observers.MutationObserver;
  const factory = new Function(
    'window',
    'document',
    'var disposed = false;\n' +
    'var __superPaused = false;\n' +
    'function superStartPaused() { return __superPaused; }\n' +
    BLOCK +
    '\nreturn {' +
    '  accept: newMainSessionsAccept,' +
    '  tick: newMainSessionsTick,' +
    '  receipt: newMainSessionsReceipt,' +
    '  newMain: newMainSessionsSnapshot,' +
    '  state: newMainState,' +
    '  lockView: topmostLockView,' +
    '  cap: function (row) { return topmostCapability(row); },' +
    '  promote: pinnedPromoteTick,' +
    '  autoTick: topmostAutoTopTick,' +
    '  autoState: autoTopState,' +
    '  pending: function () { return autoTopPending; },' +
    '  setPaused: function (v) { __superPaused = !!v; },' +
    '  gateBusy: hostCallBusy };'
  );
  const api = factory(win, dom.document);
  return {
    dom, window: win, api,
    fireTimers() { const list = [...timers.values()]; timers.clear(); for (const t of list) t.fn(); },
  };
}

const SessionInfo = { getSessionInfo: async (id) => ({ id }) };
const PinService = { calls: [], async pinSession() {} };
function clampInsertIndex(index, max) {
  if (index === undefined || !Number.isFinite(index)) return max;
  return Math.max(0, Math.min(max, Math.trunc(index)));
}
function updatePinnedRefs(refs, item, pinned, insertIndex) {
  const withoutItem = refs.filter((r) => r.type !== item.type || r.id !== item.id);
  if (!pinned) return withoutItem;
  const index = clampInsertIndex(insertIndex, withoutItem.length);
  return [...withoutItem.slice(0, index), item, ...withoutItem.slice(index)];
}
function commitOrder(h, next) {
  h.order = next.map((r) => ({ ...r }));
  h.deps[1] = h.order;
  h.commits = (h.commits || 0) + 1;
}
function makeHost(opts = {}) {
  const h = {
    order: cloneOrder(opts.order || []),
    source: opts.source || 'local',
    calls: [],
    probes: [],
    readOnly: new Set(opts.readOnly || []),
    noop: !!opts.noop,
    rejectLeft: opts.rejectFirst || 0,
    throwLeft: opts.throwFirst || 0,
    hangLeft: opts.hang || 0,
    deferLeft: opts.defer || 0,
    deferred: [],
    commits: 0,
  };
  h.deps = [
    (id, src) => { h.probes.push(id + '@' + src); return h.readOnly.has(id); },
    h.order,
    h.source,
    {},
    () => {},
    () => {},
    (next) => {
      if (h.noop) return;
      Promise.resolve().then(() => Promise.resolve()).then(() => commitOrder(h, next));
    },
  ];
  h.fn = function (e, l, c) {
    h.calls.push([e, l, c]);
    if (h.throwLeft > 0) { h.throwLeft--; throw new Error('host-sync-throw'); }
    return (async () => {
      const info = await SessionInfo.getSessionInfo(e, undefined, h.source);
      if (h.deps[0](e, h.source)) return;
      if (h.rejectLeft > 0) { h.rejectLeft--; throw new Error('host-reject'); }
      if (h.deferLeft > 0) { h.deferLeft--; return new Promise((resolve) => { h.deferred.push(resolve); }); }
      if (h.hangLeft > 0) { h.hangLeft--; return new Promise(() => {}); }
      if (h.noop) { await PinService.pinSession(e, l, l ? c : undefined, h.source); return; }
      const next = updatePinnedRefs(h.deps[1], { type: 'session', id: e }, l, c);
      h.deps[6](next);
      await PinService.pinSession(e, l, l ? c : undefined, h.source);
      void info;
    })();
  };
  h.ids = () => h.order.map((r) => r.id).join(',');
  return h;
}

function addRow(page, host, id, opts = {}) {
  const rowEl = page.dom.el('div', { 'data-session-id': id });
  if (opts.hidden) rowEl.__hidden = true;
  (opts.attachTo || page.dom.root).appendChild(rowEl);
  if (opts.fiber === false) return rowEl;
  const fiberRoot = { current: null };
  const rootF = fiber({ tag: 3, name: 'HostRoot', props: null, hooks: null, parent: null });
  rootF.stateNode = fiberRoot;
  const container = fiber({
    name: 'SidebarContainer',
    props: {},
    hooks: hookChain([[() => {}, [1, 2]], [host.fn, host.deps]]),
    parent: rootF,
  });
  const rowComponent = fiber({ name: 'SessionRow', props: { session: { id } }, hooks: null, parent: container });
  const rowDiv = fiber({ tag: 5, name: 'div', props: { 'data-session-id': id }, hooks: null, parent: rowComponent });
  fiberRoot.current = rootF;
  attachFiber(rowEl, rowDiv);
  return rowEl;
}

// ---------------------------------------------------------------------------
console.log('\n=== 1. 新建对话：可见候选自动置顶，落位后才确认 ===');
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_old1'), ref('mvs_old2')] });
  const row = addRow(page, host, 'mvs_newconv');
  page.api.accept(payload([cand('mvs_newconv')]));
  page.api.tick();
  check('1.1 走宿主 handlePinSession 三参写点（id,true,0）',
    host.calls.length === 1 && host.calls[0][0] === 'mvs_newconv' &&
    host.calls[0][1] === true && host.calls[0][2] === 0, JSON.stringify(host.calls));
  check('1.2 宿主尚未落位前回执不确认', page.api.receipt().acknowledged.length === 0);
  await settle();
  page.api.tick();
  check('1.3 落位后该会话在置顶区最上方', host.ids() === 'mvs_newconv,mvs_old1,mvs_old2', host.ids());
  check('1.4 落位后回执确认该候选',
    JSON.stringify(page.api.receipt().acknowledged) === '["mvs_newconv"]');
  check('1.5 不搬宿主 React 行（节点仍连接且父节点未变）',
    row.isConnected && row.parentElement === page.dom.root);
  check('1.6 只发起一次宿主写', host.calls.length === 1);
}

// ---------------------------------------------------------------------------
console.log('\n=== 2. 重新开始对话：同样自动置顶且保留既有手工顺序 ===');
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_a'), ref('mvs_b'), ref('mvs_c')] });
  addRow(page, host, 'mvs_restart');
  page.api.accept(payload([cand('mvs_restart', { createdAtMs: T0 + 900 })], { sequence: 3 }));
  page.api.tick();
  await settle();
  page.api.tick();
  check('2.1 重新开始对话的可见主会话置顶',
    host.ids() === 'mvs_restart,mvs_a,mvs_b,mvs_c', host.ids());
  check('2.2 既有置顶相对顺序不被破坏', host.ids().endsWith('mvs_a,mvs_b,mvs_c'));
  check('2.3 回执确认该候选',
    JSON.stringify(page.api.receipt().acknowledged) === '["mvs_restart"]');
}

// ---------------------------------------------------------------------------
console.log('\n=== 3. stale / unknown 候选忽略，不写不确认 ===');
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_a')] });
  page.api.accept(payload([cand('mvs_ghost')]));
  page.api.tick();
  await settle();
  page.api.tick();
  check('3.1 页面上不存在的候选不置顶不确认',
    host.calls.length === 0 && host.ids() === 'mvs_a' &&
    page.api.receipt().acknowledged.length === 0);
}
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_a')] });
  addRow(page, host, 'mvs_hidden', { hidden: true });
  const detached = addRow(page, host, 'mvs_detached');
  detached.remove();
  page.api.accept(payload([cand('mvs_hidden'), cand('mvs_detached')]));
  page.api.tick();
  await settle();
  page.api.tick();
  check('3.2 隐藏或已卸载的候选不置顶不确认',
    host.calls.length === 0 && host.ids() === 'mvs_a' &&
    page.api.receipt().acknowledged.length === 0);
}
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_a')] });
  addRow(page, host, 'mvs_oldcand');
  addRow(page, host, 'mvs_future');
  page.api.accept(payload([
    cand('mvs_oldcand', { createdAtMs: T0 - 1 }),
    cand('mvs_future', { createdAtMs: T0 + 5001 }),
  ]));
  page.api.tick();
  await settle();
  page.api.tick();
  check('3.3 创建时间落在运行窗口外的过期候选忽略',
    host.calls.length === 0 && page.api.state.stats.stale >= 2 &&
    page.api.receipt().acknowledged.length === 0);
}
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_a')] });
  addRow(page, host, '123456');
  addRow(page, host, 'mvs_bad-id');
  page.api.accept(payload([cand('123456'), cand('mvs_bad-id')]));
  page.api.tick();
  await settle();
  page.api.tick();
  check('3.4 非本地主会话形状/未知 id 忽略',
    host.calls.length === 0 && host.ids() === 'mvs_a' &&
    page.api.receipt().acknowledged.length === 0);
}
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_a')] });
  addRow(page, host, 'mvs_unavail');
  page.api.accept(payload([cand('mvs_unavail')], { available: false }));
  page.api.tick();
  await settle();
  page.api.tick();
  check('3.5 通道不可用（available=false）时不置顶不确认',
    host.calls.length === 0 && page.api.receipt().acknowledged.length === 0);
}
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_a')] });
  addRow(page, host, 'mvs_staleseq');
  page.api.accept(payload([], { sequence: 5 }));
  page.api.accept(payload([cand('mvs_staleseq')], { sequence: 4 }));
  page.api.tick();
  await settle();
  page.api.tick();
  check('3.6 旧 sequence 的过期投递被忽略',
    host.calls.length === 0 && host.ids() === 'mvs_a' &&
    page.api.receipt().acknowledged.length === 0);
}
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_a')], readOnly: ['mvs_ro'] });
  addRow(page, host, 'mvs_ro');
  page.api.accept(payload([cand('mvs_ro')]));
  page.api.tick();
  await settle();
  page.api.tick();
  check('3.7 只读候选被拒绝，不写不确认',
    host.calls.length === 0 && page.api.receipt().acknowledged.length === 0 &&
    page.api.state.stats.refused >= 1);
}

// ---------------------------------------------------------------------------
console.log('\n=== 4. 幂等 / 重复 delivery 不重复写宿主 ===');
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_a')] });
  addRow(page, host, 'mvs_idem');
  page.api.accept(payload([cand('mvs_idem'), cand('mvs_idem')], { sequence: 1 }));
  page.api.tick();
  check('4.1 同一载荷重复候选只发起一次宿主写', host.calls.length === 1);
  page.api.tick();
  check('4.2 在途时下一趟不重复写', host.calls.length === 1);
  await settle();
  page.api.tick();
  check('4.3 落位后重复 tick 不再写宿主',
    host.calls.length === 1 && host.ids() === 'mvs_idem,mvs_a');
  check('4.4 重复 tick 回执仍确认已应用候选',
    JSON.stringify(page.api.receipt().acknowledged) === '["mvs_idem"]');
  page.api.accept(payload([cand('mvs_idem')], { sequence: 1 }));
  page.api.tick();
  check('4.5 重复 delivery（同 sequence）保持幂等',
    host.calls.length === 1 &&
    JSON.stringify(page.api.receipt().acknowledged) === '["mvs_idem"]');
  page.api.accept(payload([cand('mvs_idem')], { sequence: 2 }));
  page.api.tick();
  check('4.6 新 sequence 再次投递同一已置顶候选仍幂等',
    host.calls.length === 1 &&
    JSON.stringify(page.api.receipt().acknowledged) === '["mvs_idem"]');
}

// ---------------------------------------------------------------------------
console.log('\n=== 5. 回执只确认真正应用的候选；失败不确认 ===');
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_a'), ref('mvs_b')], readOnly: ['mvs_ro'] });
  addRow(page, host, 'mvs_good');
  addRow(page, host, 'mvs_hidden', { hidden: true });
  addRow(page, host, 'mvs_ro');
  page.api.accept(payload([
    cand('mvs_good'),
    cand('mvs_hidden'),
    cand('mvs_ro'),
    cand('mvs_stale', { createdAtMs: T0 - 10 }),
    cand('mvs_missing'),
  ]));
  page.api.tick();
  check('5.1 只对可见可写候选发起宿主写',
    host.calls.length === 1 && host.calls[0][0] === 'mvs_good', JSON.stringify(host.calls));
  await settle();
  page.api.tick();
  check('5.2 落位后回执只含真正应用的候选',
    JSON.stringify(page.api.receipt().acknowledged) === '["mvs_good"]',
    JSON.stringify(page.api.receipt()));
  check('5.3 其余无关候选未被置顶',
    host.ids() === 'mvs_good,mvs_a,mvs_b', host.ids());
}
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_a')], noop: true });
  addRow(page, host, 'mvs_fail');
  page.api.accept(payload([cand('mvs_fail')]));
  page.api.tick();
  await settle();
  page.api.tick();
  await settle();
  page.api.tick();
  await settle();
  page.api.tick();
  check('5.4 宿主接受但不落位：有界重试后不确认',
    host.calls.length === 3 && host.ids() === 'mvs_a' &&
    page.api.receipt().acknowledged.length === 0 &&
    page.api.state.stats.failed >= 1,
    'calls=' + host.calls.length + ' ids=' + host.ids());
}

// ---------------------------------------------------------------------------
console.log('\n=== 6. 暂停保护 / 共享闸 / 手工排序 / 锁顶落点 ===');
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_a')] });
  addRow(page, host, 'mvs_paused');
  page.api.accept(payload([cand('mvs_paused')]));
  page.api.setPaused(true);
  page.api.tick();
  await settle();
  check('6.1 编辑/拖动/菜单打开期间暂停排序',
    host.calls.length === 0 && page.api.receipt().acknowledged.length === 0);
  page.api.setPaused(false);
  page.api.tick();
  await settle();
  page.api.tick();
  check('6.2 恢复后候选补到置顶区最上方',
    host.calls.length === 1 && host.ids() === 'mvs_paused,mvs_a' &&
    JSON.stringify(page.api.receipt().acknowledged) === '["mvs_paused"]');
}
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_a')] });
  addRow(page, host, 'mvs_gated');
  page.window[GATE] = { ticket: {} };
  page.api.accept(payload([cand('mvs_gated')]));
  page.api.tick();
  check('6.3 共享宿主闸被占用时本趟放弃写',
    host.calls.length === 0 && page.api.receipt().acknowledged.length === 0);
  delete page.window[GATE];
  page.api.tick();
  await settle();
  page.api.tick();
  check('6.4 闸释放后继续补写并确认',
    host.calls.length === 1 && host.ids() === 'mvs_gated,mvs_a' &&
    JSON.stringify(page.api.receipt().acknowledged) === '["mvs_gated"]');
}
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_a'), ref('mvs_manual')] });
  addRow(page, host, 'mvs_manual');
  page.api.accept(payload([cand('mvs_manual')]));
  page.api.tick();
  await settle();
  page.api.tick();
  check('6.5 新候选已在置顶区别处时用三参移到 slot 0',
    host.calls.length === 1 &&
    JSON.stringify(host.calls[0]) === '["mvs_manual",true,0]' &&
    host.ids() === 'mvs_manual,mvs_a' &&
    JSON.stringify(page.api.receipt().acknowledged) === '["mvs_manual"]');
}
{
  const page = makePage();
  const order = ['mvs_a', 'mvs_b', 'mvs_c', 'mvs_d', 'mvs_e', 'mvs_slot5'];
  const host = makeHost({ order: order.map(ref) });
  addRow(page, host, 'mvs_slot5');
  page.api.accept(payload([cand('mvs_slot5')]));
  page.api.tick();
  check('6.5b 候选已在 pinned slot 5：第一次调用三参移到 slot 0',
    host.calls.length === 1 &&
    JSON.stringify(host.calls[0]) === '["mvs_slot5",true,0]',
    JSON.stringify(host.calls));
  await settle();
  page.api.tick();
  check('6.5c 移到 slot 0 后下一 tick 确认，无关置顶会话顺序不变',
    host.ids() === 'mvs_slot5,mvs_a,mvs_b,mvs_c,mvs_d,mvs_e' &&
    JSON.stringify(page.api.receipt().acknowledged) === '["mvs_slot5"]',
    host.ids() + ' ack=' + JSON.stringify(page.api.receipt().acknowledged));
}
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_lock'), ref('mvs_b')] });
  page.api.lockView.id = 'mvs_lock';
  addRow(page, host, 'mvs_newafterlock');
  page.api.accept(payload([cand('mvs_newafterlock')]));
  page.api.tick();
  check('6.6 锁顶在场时落点紧跟锁顶之后（slot=1）',
    host.calls.length === 1 && host.calls[0][2] === 1, JSON.stringify(host.calls));
  await settle();
  page.api.tick();
  check('6.7 锁保持第一、新会话第二，随后确认',
    host.ids() === 'mvs_lock,mvs_newafterlock,mvs_b' &&
    JSON.stringify(page.api.receipt().acknowledged) === '["mvs_newafterlock"]',
    host.ids());
}
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_b')] });
  page.api.lockView.id = 'mvs_lock';
  addRow(page, host, 'mvs_lockblocked');
  page.api.accept(payload([cand('mvs_lockblocked')]));
  page.api.tick();
  await settle();
  page.api.tick();
  check('6.8 锁顶在场但证不出落点时一次写都不发生',
    host.calls.length === 0 && page.api.receipt().acknowledged.length === 0);
}


// ---------------------------------------------------------------------------
console.log('\n=== 7. 整页接线：api.refresh 投递 -> 自动置顶 -> 回执 + 既有状态点链 ===');
{
  const dom = makeDom();
  const frames = [];
  const storage = new Map();
  let pinWrites = 0;
  const windowEvents = dom.el('div');
  class MouseEvent {
    constructor(type, init) { Object.assign(this, init, { type, isTrusted: false }); }
    preventDefault = function () { if (this.cancelable) this.defaultPrevented = true; };
    stopPropagation = function () { this.cancelBubble = true; };
    stopImmediatePropagation = this.stopPropagation;
  }
  const window = {
    MouseEvent,
    MutationObserver: dom.observers.MutationObserver,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem(k, v) { if (k === 'mmxStatusSuperPinsV1') pinWrites++; storage.set(k, String(v)); },
      removeItem: (k) => storage.delete(k),
    },
    requestAnimationFrame: (fn) => frames.push(fn),
    cancelAnimationFrame() {},
    setTimeout() { return 0; }, clearTimeout() {},
    setInterval() { return 0; }, clearInterval() {},
    addEventListener: windowEvents.addEventListener.bind(windowEvents),
    removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
  };
  const globals = {
    window, document: dom.document, ...window,
    getComputedStyle: () => ({ position: 'relative' }), CSS: { escape: String },
  };
  function settleDom() {
    for (let i = 0; i < 12; i++) {
      dom.observers.flush();
      if (!frames.length && !dom.observers.pending()) return;
      for (const fn of frames.splice(0)) fn();
    }
  }
  const host = makeHost({ order: [ref('mvs_a')] });
  const pinnedSection = dom.el('div', { 'data-pinned-section': 'true' });
  const pinnedList = dom.el('div');
  pinnedSection.appendChild(pinnedList);
  dom.root.appendChild(pinnedSection);
  const rowEl = addRow({ dom, api: null }, host, 'mvs_newpage');
  settleDom();
  const run = new Function(...Object.keys(globals), 'return ' + buildBootstrapExpression({
    status: {},
    activeRunningMetadata: [],
    newMainSessions: payload([cand('mvs_newpage')]),
  }));
  const boot = run(...Object.values(globals));
  check('7.1 整页注入成功', boot.ok === true);
  check('7.2 bootstrap 投递即发出宿主写请求',
    host.calls.length === 1 && host.calls[0][0] === 'mvs_newpage', JSON.stringify(host.calls));
  check('7.3 bootstrap initial 回执在落位前不确认',
    boot.initial && boot.initial.newMainSessions &&
    boot.initial.newMainSessions.startedAtMs === T0 &&
    boot.initial.newMainSessions.acknowledged.length === 0,
    JSON.stringify(boot.initial && boot.initial.newMainSessions));
  settleDom();
  const api = window.__mmxStatus;
  await settle();
  // Emulate the host React re-render that moves the pinned row into the pinned section.
  pinnedList.appendChild(rowEl);
  settleDom();
  const second = api.refresh({ mvs_newpage: 'running' }, payload([cand('mvs_newpage')], { sequence: 2 }), [], 0);
  check('7.4 第二次 refresh 后宿主顺序落在最上方', host.ids() === 'mvs_newpage,mvs_a', host.ids());
  check('7.5 回执只确认已落位候选',
    second.newMainSessions &&
    JSON.stringify(second.newMainSessions.acknowledged) === '["mvs_newpage"]',
    JSON.stringify(second.newMainSessions));
  const dotRunning = rowEl.querySelector('[data-mmx-dot]');
  check('7.6 置顶行复用既有状态点（running）',
    !!dotRunning && dotRunning.getAttribute('data-mmx-bucket') === 'running');
  api.refresh({ mvs_newpage: 'waiting' }, payload([cand('mvs_newpage')], { sequence: 3 }), [], 0);
  const dotWaiting = rowEl.querySelector('[data-mmx-dot]');
  check('7.7 置顶行复用既有 waiting 状态语义',
    !!dotWaiting && dotWaiting.getAttribute('data-mmx-bucket') === 'waiting');
  api.dispose();
}

// ---------------------------------------------------------------------------
console.log('\n=== 8. 复查补测：raw order 非 session、失败/手工候选不永久阻塞 ===');
{
  const page = makePage();
  const folder = { type: 'folder', id: 'grp_1' };
  const host = makeHost({ order: [folder, ref('mvs_first'), ref('mvs_b')] });
  addRow(page, host, 'mvs_first');
  page.api.accept(payload([cand('mvs_first')]));
  page.api.tick();
  await settle();
  page.api.tick();
  check('8.1 无锁顶 slot0 按会话项判位：raw[0] 是非 session 仍确认第一个 session',
    host.calls.length === 0 &&
    page.api.state.stats.alreadyTop >= 1 &&
    JSON.stringify(page.api.receipt().acknowledged) === '["mvs_first"]',
    'calls=' + host.calls.length + ' ack=' + JSON.stringify(page.api.receipt().acknowledged));
}
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_a')], noop: true });
  addRow(page, host, 'mvs_fail');
  addRow(page, host, 'mvs_next');
  page.api.accept(payload([cand('mvs_fail')], { sequence: 1 }));
  for (let i = 0; i < 4; i++) {
    page.api.tick();
    await settle();
  }
  check('8.2 失败候选达到重试上限后不再写宿主',
    page.api.state.stats.failed >= 1 && host.calls.length === 3,
    'calls=' + host.calls.length);
  host.noop = false;
  page.api.accept(payload([cand('mvs_fail'), cand('mvs_next')], { sequence: 2 }));
  page.api.tick();
  await settle();
  page.api.tick();
  check('8.3 旧候选失败后，新候选仍可在新 sequence 推进并确认',
    host.calls.length === 4 &&
    host.ids() === 'mvs_next,mvs_a' &&
    JSON.stringify(page.api.receipt().acknowledged) === '["mvs_next"]',
    'calls=' + host.calls.length + ' ids=' + host.ids() +
    ' ack=' + JSON.stringify(page.api.receipt().acknowledged));
  page.api.accept(payload([cand('mvs_fail')], {
    sequence: 3,
    observedAtMs: T0 + 5000 + 120000,
  }));
  page.api.tick();
  await settle();
  page.api.tick();
  check('8.4 失败候选冷却 TTL 后可在新 sequence 重新尝试并落位',
    host.ids() === 'mvs_fail,mvs_next,mvs_a' &&
    JSON.stringify(page.api.receipt().acknowledged) === '["mvs_fail"]',
    'ids=' + host.ids() + ' ack=' + JSON.stringify(page.api.receipt().acknowledged));
}
{
  const page = makePage();
  const folder = { type: 'folder', id: 'grp_2' };
  const host = makeHost({ order: [folder, ref('mvs_a'), ref('mvs_manual')] });
  addRow(page, host, 'mvs_manual');
  page.api.accept(payload([cand('mvs_manual')]));
  page.api.tick();
  await settle();
  page.api.tick();
  check('8.5 新候选已在置顶区别处时移入前缀后的首个 session 槽 raw1',
    host.calls.length === 1 &&
    JSON.stringify(host.calls[0]) === '["mvs_manual",true,1]' &&
    host.ids() === 'grp_2,mvs_manual,mvs_a' &&
    JSON.stringify(page.api.receipt().acknowledged) === '["mvs_manual"]',
    'calls=' + host.calls.length + ' ids=' + host.ids() +
    ' ack=' + JSON.stringify(page.api.receipt().acknowledged));
}
{
  const metaRow = (over = {}) => ({
    id: 'mvs_row00001',
    createdAtMs: T0 + 1000,
    sessionSource: 'user',
    parentSessionId: null,
    sessionKind: 'conversation',
    visibility: 'visible',
    archived: 0,
    ...over,
  });
  const feed = createNewMainFeed({ startedAtMs: T0, maxTracked: 1, pendingTtlMs: 1000 });
  const base = metaRow({ id: 'mvs_base0001', createdAtMs: T0 - 5000 });
  const bad = metaRow({ id: 'mvs_bad00001', createdAtMs: T0 + 1000 });
  const good = metaRow({ id: 'mvs_good0001', createdAtMs: T0 + 3000 });
  feed.observeMetadata([base], { observedAtMs: T0 + 2000 });
  feed.observeMetadata([base, bad], { observedAtMs: T0 + 2010 });
  const delivered = feed.observeMetadata([base, bad], { observedAtMs: T0 + 2020 });
  check('8.6 未确认候选先占满 maxTracked=1 的 pending 槽位',
    delivered.candidates.length === 1 && delivered.candidates[0].id === 'mvs_bad00001',
    JSON.stringify(delivered.candidates));
  feed.observeMetadata([base, bad, good], { observedAtMs: T0 + 3010 });
  feed.observeMetadata([base, bad, good], { observedAtMs: T0 + 3020 });
  feed.observeMetadata([base, bad, good], { observedAtMs: T0 + 3030 });
  const after = feed.observeMetadata([base, bad, good], { observedAtMs: T0 + 3040 });
  check('8.7 未确认候选过有界 TTL 后释放槽位，后续新候选可交付（无需误确认）',
    after.candidates.length === 1 && after.candidates[0].id === 'mvs_good0001' &&
    feed.snapshot().pending.length === 1 && feed.snapshot().pending[0].id === 'mvs_good0001',
    JSON.stringify(after.candidates) + ' pending=' + JSON.stringify(feed.snapshot().pending));
}

console.log('\n=== 9. newMain() 只读脱敏快照与 refresh 诊断快照同步 ===');
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_old1')] });
  addRow(page, host, 'mvs_diag');
  page.api.accept(payload([cand('mvs_diag')]));
  page.api.tick();
  await settle();
  page.api.tick();
  const snap = page.api.newMain();
  const recs = Object.values(snap.records);
  const recKeys = recs.map((x) => Object.keys(x).sort().join(','));
  check('9.1 newMain() 返回白名单脱敏状态且不别名活状态',
    JSON.stringify(Object.keys(snap).sort()) === '["current","observedAtMs","records","sequence","startedAtMs","stats"]' &&
    snap.startedAtMs === T0 && snap.sequence === 1 && snap.observedAtMs === T0 + 5000 &&
    snap.current.length === 1 &&
    JSON.stringify(Object.keys(snap.current[0]).sort()) === '["createdAtMs","id"]' &&
    snap.current[0].id === 'mvs_diag' && snap.current[0].createdAtMs === T0 + 100 &&
    recs.length === 1 && recKeys.every((k) => k === 'attempts,awaiting,reason,status') &&
    snap.stats.payloads === 1 && snap.stats !== page.api.state.stats &&
    snap.current !== page.api.state.current && snap.records !== page.api.state.records,
    JSON.stringify(snap));
  check('9.2 refresh 接收第二参时同步 cfg.newMainSessions 诊断快照',
    pageSrc.includes('cfg.newMainSessions = newMainSessions;'), '刷新分支缺少同步行');
}

console.log('\n=== 10. 回归：畸形 observedAtMs、闸超时/晚到、同趟一次宿主写 ===');
{
  const page = makePage();
  page.api.accept(payload([cand('mvs_mal')], { observedAtMs: 0 }));
  check('10.1 observedAtMs=0 畸形载荷整包拒绝，不放进越界候选',
    page.api.state.current.length === 0 &&
    page.api.state.stats.lastReason === 'invalid-payload' &&
    page.api.state.stats.ignored === 1,
    JSON.stringify(page.api.state.stats));
  page.api.accept(payload([cand('mvs_mal')], { observedAtMs: T0 - 1 }));
  check('10.2 observedAtMs 早于 startedAtMs 同样拒绝',
    page.api.state.current.length === 0 &&
    page.api.state.stats.lastReason === 'invalid-payload' &&
    page.api.state.stats.ignored === 2);
  page.api.accept(payload([cand('mvs_mal')], { observedAtMs: 'x' }));
  check('10.3 observedAtMs 非整数拒绝',
    page.api.state.current.length === 0 && page.api.state.stats.ignored === 3);
  page.api.accept(payload([cand('mvs_fut', { createdAtMs: T0 + 9000 })], { observedAtMs: T0 + 5000 }));
  check('10.4 合法 observedAtMs 仍拒绝 createdAt 超上界候选',
    page.api.state.current.length === 0 && page.api.state.stats.stale === 1);
}
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_a')], defer: 2 });
  addRow(page, host, 'mvs_d1');
  page.api.accept(payload([cand('mvs_d1')]));
  page.api.tick();
  await settle();
  check('10.5 宿主 promise 挂起时占闸并记 awaiting',
    host.calls.length === 1 && page.api.gateBusy() && page.api.state.records.mvs_d1.awaiting === true);
  page.fireTimers();
  check('10.6 超时释放闸并复位 awaiting',
    !page.api.gateBusy() && page.api.state.records.mvs_d1.awaiting === false &&
    page.api.state.records.mvs_d1.reason === 'host-timeout');
  page.api.tick();
  await settle();
  check('10.7 超时后下一趟可重新发起宿主写',
    host.calls.length === 2 && page.api.gateBusy());
  host.deferred[0]();
  await settle();
  check('10.8 晚到的旧结果不释放新票、不清新 awaiting',
    page.api.gateBusy() && page.api.state.records.mvs_d1.awaiting === true && host.calls.length === 2);
  host.deferred[1]();
  await settle();
  check('10.9 新票正常结算后闸释放、awaiting 复位',
    !page.api.gateBusy() && page.api.state.records.mvs_d1.awaiting === false);
}
{
  const dom = makeDom();
  const frames = [];
  const storage = new Map();
  const windowEvents = dom.el('div');
  class MouseEvent {
    constructor(type, init) { Object.assign(this, init, { type, isTrusted: false }); }
    preventDefault() {}
    stopPropagation() {}
    stopImmediatePropagation() {}
  }
  const window = {
    MouseEvent,
    MutationObserver: dom.observers.MutationObserver,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem(k, v) { storage.set(k, String(v)); },
      removeItem: (k) => storage.delete(k),
    },
    requestAnimationFrame: (fn) => frames.push(fn),
    cancelAnimationFrame() {},
    setTimeout() { return 0; }, clearTimeout() {},
    setInterval() { return 0; }, clearInterval() {},
    addEventListener: windowEvents.addEventListener.bind(windowEvents),
    removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
  };
  const globals = {
    window, document: dom.document, ...window,
    getComputedStyle: () => ({ position: 'relative' }), CSS: { escape: String },
  };
  const host = makeHost({ order: [ref('mvs_a')], throwFirst: 1 });
  const pinnedSection = dom.el('div', { 'data-pinned-section': 'true' });
  const pinnedList = dom.el('div');
  pinnedSection.appendChild(pinnedList);
  dom.root.appendChild(pinnedSection);
  addRow({ dom, api: null }, host, 'mvs_p1');
  addRow({ dom, api: null }, host, 'mvs_p2');
  for (let i = 0; i < 12; i++) {
    dom.observers.flush();
    if (!frames.length && !dom.observers.pending()) break;
    for (const fn of frames.splice(0)) fn();
  }
  const run = new Function(...Object.keys(globals), 'return ' + buildBootstrapExpression({
    status: {}, activeRunningMetadata: [],
    newMainSessions: payload([cand('mvs_p1'), cand('mvs_p2')]),
  }));
  run(...Object.values(globals));
  check('10.10 同趟首个宿主写抛错后不再同趟发起第二次宿主写',
    host.calls.length === 1 && host.calls[0][0] === 'mvs_p1', JSON.stringify(host.calls));
  const api = window.__mmxStatus;
  api.refresh({}, payload([cand('mvs_p1'), cand('mvs_p2')], { sequence: 2 }), [], 0);
  check('10.11 下一趟 refresh 才可再发起一次宿主写',
    host.calls.length === 2 && host.calls[1][0] === 'mvs_p1', JSON.stringify(host.calls));
}
// ---------------------------------------------------------------------------
console.log('\n=== 11. 新主会话落位后，运行中会话上浮不得把它顶下去 ===');
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_run'), ref('mvs_old')] });
  const newRow = addRow(page, host, 'mvs_newconv');
  addRow(page, host, 'mvs_run');
  addRow(page, host, 'mvs_old');
  page.api.accept(payload([cand('mvs_newconv')]));
  page.api.tick();
  await settle();
  page.api.tick();
  check('11.1 新主会话先落到置顶最上方',
    host.ids() === 'mvs_newconv,mvs_run,mvs_old', host.ids());
  const cap = page.api.cap(newRow);
  const status = { mvs_newconv: 'idle', mvs_run: 'running', mvs_old: 'idle' };
  for (let i = 0; i < 5; i++) { page.api.promote(cap, status); await settle(); }
  check('11.2 运行中置顶会话上浮后仍排在新主会话之后',
    host.ids() === 'mvs_newconv,mvs_run,mvs_old', host.ids());
  check('11.3 运行中会话已在新主会话之后时不产生额外宿主写',
    host.calls.length === 1, JSON.stringify(host.calls));
}
// ---------------------------------------------------------------------------
console.log('\n=== 12. 手工排序 / 取消置顶后 reservation 失效 ===');
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_run'), ref('mvs_newconv'), ref('mvs_old')] });
  const newRow = addRow(page, host, 'mvs_newconv');
  addRow(page, host, 'mvs_run');
  page.api.accept(payload([cand('mvs_newconv')]));
  page.api.tick();
  await settle();
  page.api.tick();
  check('12.1 新主会话落到基准槽并记 reservation',
    page.api.state.priorityId === 'mvs_newconv' &&
    host.ids() === 'mvs_newconv,mvs_run,mvs_old',
    host.ids());
  // 用户手工把新主会话拖离保留槽。
  commitOrder(host, [ref('mvs_run'), ref('mvs_newconv'), ref('mvs_old')]);
  const cap = page.api.cap(newRow);
  const status = { mvs_newconv: 'idle', mvs_run: 'running', mvs_old: 'idle' };
  const callsBefore = host.calls.length;
  for (let i = 0; i < 5; i++) { page.api.promote(cap, status); await settle(); }
  check('12.2 手工拖走后 reservation 失效，running 上升沿不按旧槽位错位',
    host.ids() === 'mvs_run,mvs_newconv,mvs_old' && host.calls.length === callsBefore,
    host.ids() + ' calls=' + JSON.stringify(host.calls));
}
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_run'), ref('mvs_unpin')] });
  const newRow = addRow(page, host, 'mvs_unpin');
  addRow(page, host, 'mvs_run');
  page.api.accept(payload([cand('mvs_unpin')]));
  page.api.tick();
  await settle();
  page.api.tick();
  // 用户取消置顶：新主会话从顺序里消失。
  commitOrder(host, [ref('mvs_run')]);
  const cap = page.api.cap(newRow);
  const status = { mvs_unpin: 'idle', mvs_run: 'running' };
  const callsBefore = host.calls.length;
  for (let i = 0; i < 5; i++) { page.api.promote(cap, status); await settle(); }
  check('12.3 取消置顶后 reservation 失效，运行中会话留在最顶',
    host.ids() === 'mvs_run' && host.calls.length === callsBefore,
    host.ids() + ' calls=' + JSON.stringify(host.calls));
}

console.log('\n=== 13. 锁顶与 priorityId 同 id ===');
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_x'), ref('mvs_b')] });
  const xRow = addRow(page, host, 'mvs_x');
  addRow(page, host, 'mvs_b');
  page.api.accept(payload([cand('mvs_x')]));
  page.api.tick();
  await settle();
  page.api.tick();
  check('13.1 新主会话在 raw0 记 reservation',
    page.api.state.priorityId === 'mvs_x' && host.ids() === 'mvs_x,mvs_b',
    host.ids());
  page.api.lockView.id = 'mvs_x';
  const cap = page.api.cap(xRow);
  const status = { mvs_x: 'idle', mvs_b: 'running' };
  const callsBefore = host.calls.length;
  for (let i = 0; i < 5; i++) { page.api.promote(cap, status); await settle(); }
  check('13.2 topId 与锁顶同 id 时落点仍是锁后 raw1，不返回 slot 2',
    host.ids() === 'mvs_x,mvs_b' && host.calls.length === callsBefore,
    host.ids() + ' calls=' + JSON.stringify(host.calls));
}

console.log('\n=== 14. 未确认新会话候选与锁顶同 id ===');
{
  const page = makePage();
  const host = makeHost({ order: [ref('mvs_lock'), ref('mvs_b')] });
  addRow(page, host, 'mvs_lock');
  addRow(page, host, 'mvs_b');
  page.api.lockView.id = 'mvs_lock';
  page.api.accept(payload([cand('mvs_lock')]));
  page.api.tick();
  await settle();
  check('14.1 候选与锁顶同 id 时不写 slot 1，锁顶仍在 raw0',
    host.calls.length === 0 && host.ids() === 'mvs_lock,mvs_b',
    host.ids() + ' calls=' + JSON.stringify(host.calls));
  check('14.2 该候选被吸收确认',
    page.api.state.records.mvs_lock &&
    page.api.state.records.mvs_lock.status === 'done' &&
    JSON.stringify(page.api.receipt().acknowledged) === '["mvs_lock"]',
    page.api.state.records.mvs_lock && page.api.state.records.mvs_lock.reason);
}

console.log('\n=== 15. auto-top pending slot 记录真实 autoSlot ===');
{
  const page = makePage();
  const host = makeHost({
    order: [ref('mvs_lock'), ref('mvs_b'), ref('mvs_newafter')],
  });
  const newRow = addRow(page, host, 'mvs_newafter');
  addRow(page, host, 'mvs_lock');
  addRow(page, host, 'mvs_b');
  page.api.lockView.id = 'mvs_lock';
  page.api.accept(payload([cand('mvs_newafter')]));
  page.api.tick();
  await settle();
  page.api.tick();
  check('15.1 新主会话落在锁后 raw1',
    host.ids() === 'mvs_lock,mvs_newafter,mvs_b' &&
    page.api.state.priorityId === 'mvs_newafter',
    host.ids());
  const cap = page.api.cap(newRow);
  page.api.autoTick(cap);
  page.api.autoTick(cap); // 建立成员基线
  check('15.2 基线稳定后无候选写',
    host.calls.length === 1, JSON.stringify(host.calls));
  addRow(page, host, 'mvs_extra');
  commitOrder(host, [
    ref('mvs_lock'), ref('mvs_newafter'), ref('mvs_b'), ref('mvs_extra'),
  ]);
  const cap2 = page.api.cap(newRow);
  page.api.autoTick(cap2);
  page.api.autoTick(cap2);
  const pend = page.api.pending();
  check('15.3 新成员落点是真实 autoSlot 2（锁顶 + 新主会话占 raw1）',
    host.calls.length === 2 &&
    JSON.stringify(host.calls[1]) === '["mvs_extra",true,2]' &&
    !!pend && pend.slot === 2,
    JSON.stringify(host.calls) + ' pending=' + JSON.stringify(pend));
  const maxBudget = page.api.autoState.budget;
  await settle();
  const cap3 = page.api.cap(newRow);
  page.api.autoTick(cap3); // 感知宿主改序
  page.api.autoTick(cap3); // 确认落位
  check('15.4 落位成功后确认且不误扣预算',
    host.ids() === 'mvs_lock,mvs_newafter,mvs_extra,mvs_b' &&
    page.api.autoState.confirmed === 1 &&
    page.api.autoState.failed === 0 &&
    page.api.autoState.budget === maxBudget,
    host.ids() + ' confirmed=' + page.api.autoState.confirmed +
    ' failed=' + page.api.autoState.failed +
    ' budget=' + page.api.autoState.budget + '/' + maxBudget);
}

// ---------------------------------------------------------------------------
console.log('\n=== 16. 非 session 前缀组合回归：槽位一律 RAW 坐标 ===');
{
  const page = makePage();
  const folder = { type: 'folder', id: 'grp_9' };
  const host = makeHost({ order: [folder, ref('mvs_old'), ref('mvs_run')] });
  const newRow = addRow(page, host, 'mvs_newconv');
  addRow(page, host, 'mvs_old');
  addRow(page, host, 'mvs_run');
  page.api.accept(payload([cand('mvs_newconv')]));
  page.api.tick();
  await settle();
  page.api.tick();
  check('16.1 前缀留在 raw0，新主会话落到首个 session 槽 raw1',
    host.ids() === 'grp_9,mvs_newconv,mvs_old,mvs_run' &&
    page.api.state.priorityId === 'mvs_newconv' &&
    host.calls.length === 1 && host.calls[0][2] === 1,
    host.ids() + ' calls=' + JSON.stringify(host.calls));
  const status = { mvs_newconv: 'idle', mvs_old: 'idle', mvs_run: 'running' };
  for (let i = 0; i < 5; i++) { page.api.promote(page.api.cap(newRow), status); await settle(); }
  check('16.2 running 上浮排到新主之后（raw2），前缀与新主都不被挤走',
    host.ids() === 'grp_9,mvs_newconv,mvs_run,mvs_old' &&
    host.calls.length === 2 && JSON.stringify(host.calls[1]) === '["mvs_run",true,2]',
    host.ids() + ' calls=' + JSON.stringify(host.calls));
  const callsAfter = host.calls.length;
  for (let i = 0; i < 3; i++) { page.api.promote(page.api.cap(newRow), status); await settle(); }
  check('16.3 running 已就位后稳态不再产生宿主写',
    host.ids() === 'grp_9,mvs_newconv,mvs_run,mvs_old' && host.calls.length === callsAfter,
    host.ids() + ' calls=' + host.calls.length);
}
{
  const page = makePage();
  const folder = { type: 'folder', id: 'grp_9' };
  const host = makeHost({ order: [folder, ref('mvs_newafter'), ref('mvs_b')] });
  const newRow = addRow(page, host, 'mvs_newafter');
  addRow(page, host, 'mvs_b');
  page.api.accept(payload([cand('mvs_newafter')]));
  page.api.tick();
  await settle();
  page.api.tick();
  check('16.4 新主已在前缀后首个 session 槽：确认并记 reservation',
    host.calls.length === 0 &&
    page.api.state.priorityId === 'mvs_newafter' &&
    JSON.stringify(page.api.receipt().acknowledged) === '["mvs_newafter"]',
    host.ids() + ' calls=' + JSON.stringify(host.calls));
  const cap = page.api.cap(newRow);
  page.api.autoTick(cap);
  page.api.autoTick(cap); // 建立成员基线
  addRow(page, host, 'mvs_extra');
  commitOrder(host, [folder, ref('mvs_newafter'), ref('mvs_b'), ref('mvs_extra')]);
  const cap2 = page.api.cap(newRow);
  page.api.autoTick(cap2);
  page.api.autoTick(cap2);
  check('16.5 新置顶补位让过前缀与新主，写到 raw2 且不挤走新主',
    host.calls.length === 1 &&
    JSON.stringify(host.calls[0]) === '["mvs_extra",true,2]' &&
    page.api.pending() && page.api.pending().slot === 2,
    host.ids() + ' calls=' + JSON.stringify(host.calls));
  await settle();
  const cap3 = page.api.cap(newRow);
  page.api.autoTick(cap3);
  page.api.autoTick(cap3);
  check('16.6 前缀共存下新置顶落位确认且无额外写',
    host.calls.length === 1 &&
    host.ids() === 'grp_9,mvs_newafter,mvs_extra,mvs_b' &&
    page.api.autoState.confirmed === 1 && page.api.autoState.failed === 0,
    host.ids() + ' confirmed=' + page.api.autoState.confirmed +
    ' failed=' + page.api.autoState.failed);
}

console.log('\nnew-main-apply: ' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exitCode = 1;
