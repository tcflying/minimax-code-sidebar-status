// Fake-DOM test for the latest-running session auto-promotion in the super pin area.
import assert from 'node:assert/strict';
import { buildBootstrapExpression } from './lib/page-script.mjs';
import { makeDom } from './testlib/fake-dom.mjs';

const key = 'mmxStatusSuperPinsV1';

function createPage(opts = {}) {
  const { document, root, el, observers } = makeDom();
  const frames = [], storage = new Map();
  storage.set(key, JSON.stringify(opts.saved || []));
  let pinWrites = 0;
  const windowEvents = el('div');
  class MouseEvent {
    constructor(type, init) { Object.assign(this, init, { type, isTrusted: false }); }
    preventDefault = function () { if (this.cancelable) this.defaultPrevented = true; };
    stopPropagation = function () { this.cancelBubble = true; };
    stopImmediatePropagation = this.stopPropagation;
  }
  const window = {
    MouseEvent, MutationObserver: observers.MutationObserver,
    localStorage: {
      getItem: k => storage.get(k) ?? null,
      setItem(k, v) { if (k === key) pinWrites++; storage.set(k, String(v)); },
      removeItem: k => storage.delete(k),
    },
    requestAnimationFrame: fn => frames.push(fn), cancelAnimationFrame() {},
    setTimeout() {}, clearTimeout() {}, setInterval() {}, clearInterval() {},
    addEventListener: windowEvents.addEventListener.bind(windowEvents),
    removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
  };
  const globals = { window, document, ...window,
    getComputedStyle: () => ({ position: 'relative' }), CSS: { escape: String } };

  function settle() {
    for (let i = 0; i < 12; i++) {
      observers.flush();
      if (!frames.length && !observers.pending()) return;
      for (const fn of frames.splice(0)) fn();
    }
    assert.fail('DOM mutations keep scheduling frames');
  }

  function row(id) {
    const box = (cls, ...children) => el('div', { class: cls }, children);
    const main = el('button', { type: 'button', 'data-shortcut-session-target': id,
      class: 'rounded-lg flex items-center w-full' }, [
      box('min-w-0 flex-1', box('flex items-center', el('span', { class: 'flex items-center' }),
        el('span', { class: 'flex-1 truncate', text: 'Session ' + id }))),
    ]);
    const action = () => el('button', { class: 'flex items-center', 'data-pinned-no-drag': 'true' }, [el('svg')]);
    const strip = box('absolute flex items-center right-1 top-1/2',
      el('span', { class: 'flex items-center shrink-0' }, [el('svg')]),
      box('items-center hidden group-hover:flex', action(), action()));
    const node = box('', box('relative group rounded-lg', main, strip));
    node.setAttribute('data-session-id', id);
    return node;
  }

  const ids = opts.rows || opts.saved || ['a', 'b', 'c'];
  const list = el('div', {}, ids.map(row));
  const section = el('div', { 'data-pinned-section': 'true' }, [el('header'), list]);
  root.appendChild(section);
  settle();

  const run = new Function(...Object.keys(globals), 'return ' + buildBootstrapExpression({
    status: opts.status || {},
    activeRunningMetadata: opts.meta || [],
  }));
  assert.equal(run(...Object.values(globals)).ok, true);
  settle();

  const panel = () => document.querySelector('#mmx-super-pins');
  const order = () => Array.from(document.querySelectorAll('#mmx-super-pins [data-mmx-super-id]'))
    .map(n => n.getAttribute('data-mmx-super-id'));
  const savedOrder = () => JSON.parse(storage.get(key) || '[]');
  const refresh = (status, meta) => {
    if (meta !== undefined) window.__mmxStatus.refresh(status, undefined, meta);
    else window.__mmxStatus.refresh(status);
    settle();
  };
  function dragStart(from) {
    const rows = panel().querySelectorAll('[data-mmx-super-id]');
    const rect = (top, height) => ({ top, bottom: top + height, left: 0, right: 200, width: 200, height });
    panel().getBoundingClientRect = () => rect(0, 30 + rows.length * 30);
    rows.forEach((r, i) => { r.getBoundingClientRect = () => rect(30 + i * 30, 30); });
    const button = rows[from].querySelectorAll('button')[0];
    let captured;
    button.setPointerCapture = id => { captured = id; };
    button.releasePointerCapture = id => { if (captured === id) captured = undefined; };
    const send = (type, clientY, clientX = 50) => button.dispatch(type, {
      isTrusted: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0,
      buttons: type === 'pointerdown' || type === 'pointermove' ? 1 : 0,
      currentTarget: button, clientX, clientY, detail: 0,
    });
    document.elementFromPoint = (clientX, clientY) => {
      if (clientX < 0 || clientX >= 200) return null;
      const r = rows[Math.floor(clientY / 30) - 1];
      return r ? r.querySelectorAll('button')[clientX >= 170 ? 1 : 0] : null;
    };
    const y = to => 45 + to * 30 + (to < from ? -8 : 8);
    send('pointerdown', 45 + from * 30, 50);
    return {
      move(to) { send('pointermove', y(to), 50); settle(); },
      end(to) { send('pointermove', y(to), 50); settle(); send('pointerup', y(to), 50); settle(); },
    };
  }
  function drag(from, to) { dragStart(from).end(to); }
  function dispose() { try { window.__mmxStatus.dispose(); } catch (e) {} settle(); }

  return { document, root, el, window, storage, settle, panel, order, savedOrder,
    refresh, dragStart, drag, dispose, list, section, pinWrites: () => pinWrites };
}

const cases = [];
function test(name, fn) {
  const page = fn();
  if (page && page.dispose) page.dispose();
  cases.push(name);
  console.log('PASS ' + name);
}

test('1 initial injection promotes already-running pinned sessions by reliable start time; ignores unreliable; keeps non-running stable and duplicate-free', () => {
  const p = createPage({
    saved: ['a', 'b', 'c', 'd', 'e'],
    status: { a: 'running', c: 'running', d: 'running', e: 'running' },
    meta: [
      { id: 'a', activeRunningSinceMs: 1500, activeRunningSequence: 1, sortable: true },
      { id: 'c', activeRunningSinceMs: 9000, activeRunningSequence: 9, sortable: false },
      { id: 'e', activeRunningSinceMs: 2500, activeRunningSequence: 3, sortable: true },
      { id: 'd', activeRunningSinceMs: 3000, activeRunningSequence: 4, sortable: true },
    ],
  });
  const hostOrder = p.list.children.map(n => n.getAttribute('data-session-id'));
  assert.deepEqual(p.order(), ['d', 'e', 'a', 'b', 'c']);
  assert.deepEqual(p.savedOrder(), ['d', 'e', 'a', 'b', 'c']);
  assert.deepEqual(new Set(p.order()).size, p.order().length, 'no duplicates');
  assert.deepEqual(p.list.children.map(n => n.getAttribute('data-session-id')), hostOrder, 'normal pinned rows untouched');
  return p;
});

test('2 multiple starts sort by true latest time despite metadata array order; same cycle never overrides manual drag', () => {
  const p = createPage({ saved: ['a', 'b', 'c', 'd'], status: {} });
  p.refresh({ b: 'running', c: 'running' }, [
    { id: 'b', activeRunningSinceMs: 100, activeRunningSequence: 1, sortable: true },
    { id: 'c', activeRunningSinceMs: 300, activeRunningSequence: 2, sortable: true },
  ]);
  assert.deepEqual(p.order(), ['c', 'b', 'a', 'd']);
  for (let i = 0; i < 4; i++) {
    p.refresh({ b: 'running', c: 'running' }, [
      { id: 'c', activeRunningSinceMs: 300, activeRunningSequence: 2, sortable: true },
      { id: 'b', activeRunningSinceMs: 100, activeRunningSequence: 1, sortable: true },
    ]);
    assert.deepEqual(p.order(), ['c', 'b', 'a', 'd'], 'same cycle round ' + i);
  }
  // d starts later -> only d is fresh and rises to #1.
  p.refresh({ b: 'running', c: 'running', d: 'running' }, [
    { id: 'b', activeRunningSinceMs: 100, activeRunningSequence: 1, sortable: true },
    { id: 'c', activeRunningSinceMs: 300, activeRunningSequence: 2, sortable: true },
    { id: 'd', activeRunningSinceMs: 500, activeRunningSequence: 3, sortable: true },
  ]);
  assert.deepEqual(p.order(), ['d', 'c', 'b', 'a']);
  // Manual drag d to the end; same running cycle must not pull it back.
  p.drag(0, 3);
  assert.deepEqual(p.order(), ['c', 'b', 'a', 'd']);
  assert.deepEqual(p.savedOrder(), ['c', 'b', 'a', 'd']);
  p.refresh({ b: 'running', c: 'running', d: 'running' }, [
    { id: 'b', activeRunningSinceMs: 100, activeRunningSequence: 1, sortable: true },
    { id: 'c', activeRunningSinceMs: 300, activeRunningSequence: 2, sortable: true },
    { id: 'd', activeRunningSinceMs: 500, activeRunningSequence: 3, sortable: true },
  ]);
  assert.deepEqual(p.order(), ['c', 'b', 'a', 'd'], 'manual order survives same cycle');
  return p;
});

test('3 status disappears then restarts promotes again even with the same start time', () => {
  const p = createPage({
    saved: ['a', 'b', 'c'],
    status: { c: 'running' },
    meta: [{ id: 'c', activeRunningSinceMs: 500, activeRunningSequence: 1, sortable: true }],
  });
  assert.deepEqual(p.order(), ['c', 'a', 'b']);
  p.drag(0, 2);
  assert.deepEqual(p.order(), ['a', 'b', 'c']);
  p.refresh({}, []);
  assert.deepEqual(p.order(), ['a', 'b', 'c']);
  p.refresh({ c: 'running' }, [{ id: 'c', activeRunningSinceMs: 500, activeRunningSequence: 8, sortable: true }]);
  assert.deepEqual(p.order(), ['c', 'a', 'b'], 'new running cycle re-promotes');
  return p;
});

test('4 no activeMeta passed does not treat full status snapshot as fresh starts', () => {
  const p = createPage({ saved: ['a', 'b', 'c'], status: {} });
  p.refresh({ c: 'running' });
  assert.deepEqual(p.order(), ['a', 'b', 'c']);
  p.refresh({ c: 'running' }, []);
  assert.deepEqual(p.order(), ['a', 'b', 'c']);
  // Reliable metadata for that already-running session is handled once available.
  p.refresh({ c: 'running' }, [{ id: 'c', activeRunningSinceMs: 700, activeRunningSequence: 1, sortable: true }]);
  assert.deepEqual(p.order(), ['c', 'a', 'b']);
  return p;
});

test('5 drag in progress pauses promotion and finishes it after pointerup', () => {
  const p = createPage({ saved: ['a', 'b', 'c'], status: {} });
  const d = p.dragStart(2); // dragging c upward
  d.move(0);
  assert.equal(p.document.querySelector('#mmx-super-pins') !== null, true);
  p.refresh({ a: 'running' }, [{ id: 'a', activeRunningSinceMs: 900, activeRunningSequence: 1, sortable: true }]);
  assert.deepEqual(p.order(), ['a', 'b', 'c'], 'must not reorder while pointer is down');
  d.end(0);
  assert.deepEqual(p.order(), ['a', 'c', 'b'], 'drag c to front applied, then deferred a promoted to #1');
  return p;
});

test('6 pinned-row edit pauses promotion and finishes after edit ends', () => {
  const p = createPage({ saved: ['a', 'b', 'c'], status: {} });
  const input = p.el('input', { type: 'text' });
  p.section.appendChild(input);
  p.document.activeElement = input;
  p.refresh({ c: 'running' }, [{ id: 'c', activeRunningSinceMs: 800, activeRunningSequence: 1, sortable: true }]);
  assert.deepEqual(p.order(), ['a', 'b', 'c'], 'must not reorder during pinned-row edit');
  input.remove();
  delete p.document.activeElement;
  p.refresh({ c: 'running' }, [{ id: 'c', activeRunningSinceMs: 800, activeRunningSequence: 1, sortable: true }]);
  assert.deepEqual(p.order(), ['c', 'a', 'b'], 'deferred promotion completes');
  return p;
});

test('6b persistent focused main composer contenteditable does not block promotion', () => {
  const p = createPage({ saved: ['a', 'b', 'c'], status: {} });
  const composer = p.el('div', { contenteditable: 'true', class: 'composer' });
  p.root.appendChild(composer);
  p.document.activeElement = composer;
  p.refresh({ c: 'running' }, [{ id: 'c', activeRunningSinceMs: 800, activeRunningSequence: 1, sortable: true }]);
  assert.deepEqual(p.order(), ['c', 'a', 'b'], 'main composer focus must not pause super ordering');
  return p;
});

test('6c super-panel rename marker pauses promotion and finishes after rename ends', () => {
  const p = createPage({ saved: ['a', 'b', 'c'], status: {} });
  p.panel().setAttribute('data-mmx-super-renaming', 'a');
  const input = p.el('input', { type: 'text' });
  p.panel().querySelector('[data-mmx-super-id="a"]').appendChild(input);
  p.document.activeElement = input;
  p.refresh({ c: 'running' }, [{ id: 'c', activeRunningSinceMs: 820, activeRunningSequence: 1, sortable: true }]);
  assert.deepEqual(p.order(), ['a', 'b', 'c'], 'must not reorder during super inline rename');
  input.remove();
  p.panel().removeAttribute('data-mmx-super-renaming');
  delete p.document.activeElement;
  p.refresh({ c: 'running' }, [{ id: 'c', activeRunningSinceMs: 820, activeRunningSequence: 1, sortable: true }]);
  assert.deepEqual(p.order(), ['c', 'a', 'b'], 'deferred promotion completes after super rename');
  return p;
});

test('7 hidden leftover or unrelated visible menus do not block; visible related menu pauses then finishes', () => {
  const p = createPage({ saved: ['a', 'b', 'c'], status: {} });
  const hiddenMenu = p.el('div', { class: 'ant-dropdown-menu', role: 'menu' });
  hiddenMenu.__hidden = true;
  hiddenMenu.appendChild(p.el('span', { class: 'matrix-menu-item', text: '取消置顶' }));
  p.root.appendChild(hiddenMenu);
  const unrelated = p.el('div', { class: 'ant-dropdown-menu', role: 'menu' });
  unrelated.appendChild(p.el('span', { class: 'other-item', text: 'x' }));
  p.root.appendChild(unrelated);
  p.refresh({ b: 'running' }, [{ id: 'b', activeRunningSinceMs: 650, activeRunningSequence: 1, sortable: true }]);
  assert.deepEqual(p.order(), ['b', 'a', 'c'], 'hidden/unrelated menus must not pause');
  // Force b back to a later position via drag, then test a related visible menu.
  p.drag(0, 2);
  assert.deepEqual(p.order(), ['a', 'c', 'b']);
  const menu = p.el('div', { class: 'ant-dropdown-menu', role: 'menu' });
  menu.appendChild(p.el('span', { class: 'matrix-menu-item', text: '加入超级置顶' }));
  p.root.appendChild(menu);
  p.refresh({ b: 'running', c: 'running' }, [
    { id: 'b', activeRunningSinceMs: 650, activeRunningSequence: 1, sortable: true },
    { id: 'c', activeRunningSinceMs: 900, activeRunningSequence: 2, sortable: true },
  ]);
  assert.deepEqual(p.order(), ['a', 'c', 'b'], 'must not reorder while related menu open');
  menu.remove();
  p.refresh({ b: 'running', c: 'running' }, [
    { id: 'b', activeRunningSinceMs: 650, activeRunningSequence: 1, sortable: true },
    { id: 'c', activeRunningSinceMs: 900, activeRunningSequence: 2, sortable: true },
  ]);
  assert.deepEqual(p.order(), ['c', 'a', 'b'], 'deferred promotion completes after related menu closes');
  return p;
});

test('8 non-running add/remove semantics unchanged', () => {
  const p = createPage({ saved: ['a', 'b', 'c'], rows: ['a', 'b', 'c', 'd'], status: {} });
  const removeBtn = p.panel().querySelector('[data-mmx-super-id="b"] [data-mmx-super-toggle="b"]');
  assert.ok(removeBtn);
  removeBtn.dispatch('click', { isTrusted: true, detail: 1 });
  p.settle();
  assert.deepEqual(p.order(), ['a', 'c']);
  const addBtn = p.document.querySelector('[data-session-id="d"] [data-mmx-super-toggle="d"]');
  assert.ok(addBtn);
  addBtn.dispatch('click', { isTrusted: true, detail: 1 });
  p.settle();
  assert.deepEqual(p.order(), ['a', 'c', 'd'], 'non-running add still appends');
  return p;
});

test('9 waiting does not trigger promotion by itself; running transition and same-cycle manual order behave', () => {
  const p = createPage({
    saved: ['a', 'b', 'c'],
    status: { b: 'waiting', c: 'running' },
    meta: [
      { id: 'b', activeRunningSinceMs: 200, activeRunningSequence: 1, sortable: true },
      { id: 'c', activeRunningSinceMs: 400, activeRunningSequence: 2, sortable: true },
    ],
  });
  assert.deepEqual(p.order(), ['c', 'a', 'b'], 'only running c promotes; waiting b stays');
  p.refresh({ b: 'waiting', c: 'running' }, [
    { id: 'b', activeRunningSinceMs: 200, activeRunningSequence: 1, sortable: true },
    { id: 'c', activeRunningSinceMs: 400, activeRunningSequence: 2, sortable: true },
  ]);
  assert.deepEqual(p.order(), ['c', 'a', 'b'], 'waiting never re-promotes');
  p.refresh({ b: 'running', c: 'running' }, [
    { id: 'b', activeRunningSinceMs: 200, activeRunningSequence: 1, sortable: true },
    { id: 'c', activeRunningSinceMs: 400, activeRunningSequence: 2, sortable: true },
  ]);
  assert.deepEqual(p.order(), ['c', 'b', 'a'], 'b promotes on running, but stays below newer running c');
  p.drag(1, 2);
  assert.deepEqual(p.order(), ['c', 'a', 'b']);
  p.refresh({ b: 'waiting', c: 'running' }, [
    { id: 'b', activeRunningSinceMs: 200, activeRunningSequence: 1, sortable: true },
    { id: 'c', activeRunningSinceMs: 400, activeRunningSequence: 2, sortable: true },
  ]);
  assert.deepEqual(p.order(), ['c', 'a', 'b'], 'manual order survives waiting phase');
  p.refresh({ b: 'running', c: 'running' }, [
    { id: 'b', activeRunningSinceMs: 200, activeRunningSequence: 1, sortable: true },
    { id: 'c', activeRunningSinceMs: 400, activeRunningSequence: 2, sortable: true },
  ]);
  assert.deepEqual(p.order(), ['c', 'a', 'b'], 'same cycle across waiting/running keeps manual order');
  return p;
});

test('10 late older since does not overtake a newer running session', () => {
  const p = createPage({
    saved: ['a', 'b', 'c'],
    status: { c: 'running' },
    meta: [{ id: 'c', activeRunningSinceMs: 300, activeRunningSequence: 2, sortable: true }],
  });
  assert.deepEqual(p.order(), ['c', 'a', 'b']);
  p.refresh({ b: 'running', c: 'running' }, [
    { id: 'b', activeRunningSinceMs: 200, activeRunningSequence: 1, sortable: true },
    { id: 'c', activeRunningSinceMs: 300, activeRunningSequence: 2, sortable: true },
  ]);
  assert.deepEqual(p.order(), ['c', 'b', 'a'], 'older b goes after newer running c, ahead of idle a');
  return p;
});

console.log('\nAll super-latest tests passed (' + cases.length + ' cases).');
