// Offline behaviour test of the full shipped bootstrap, including its observers.
import assert from 'node:assert/strict';
import { buildBootstrapExpression } from './lib/page-script.mjs';
import { attachFiber, fiber, makeDom } from './testlib/fake-dom.mjs';

const { document, root, el, observers } = makeDom();
const frames = [], opened = [], storage = new Map();
const key = 'mmxStatusSuperPinsV1';
let pinWrites = 0;
const windowEvents = el('div');
// Fake DOM separates document capture from node bubbling.
class MouseEvent {
  constructor(type, init) { Object.assign(this, init, { type, isTrusted: false }); }
  preventDefault = function () { if (this.cancelable) this.defaultPrevented = true; };
  stopPropagation = function () { this.cancelBubble = true; };
  stopImmediatePropagation = this.stopPropagation;
}
function dispatchMouse(event) {
  event.target = this;
  if (this.isConnected) event = document.dispatch(event.type, event);
  if (!event.cancelBubble) event = this.dispatch(event.type, event);
  return !event.defaultPrevented;
}
const window = {
  MouseEvent, MutationObserver: observers.MutationObserver,
  localStorage: {
    getItem: k => storage.get(k) ?? null,
    setItem(k, v) {
      if (k === key) pinWrites++;
      storage.set(k, String(v));
    },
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
function inject() {
  const run = new Function(...Object.keys(globals), 'return ' + buildBootstrapExpression({ status: {} }));
  assert.equal(run(...Object.values(globals)).ok, true);
  settle();
}
const menus = [];
function row(id) {
  // logs/superpin-layout/layout.json:6-8, without any pre-existing lock control.
  const box = (cls, ...children) => el('div', { class: cls }, children);
  const main = el('button', { type: 'button', 'data-shortcut-session-target': id,
    'data-session-rename-trigger': id,
    class: 'rounded-lg flex items-center w-full' }, [
    box('min-w-0 flex-1', box('flex items-center', el('span', { class: 'flex items-center' }),
      el('span', { class: 'flex-1 truncate', text: 'Session ' + id }))),
  ]);
  const action = () => el('button', { class: 'flex items-center', 'data-pinned-no-drag': 'true' }, [el('svg')]);
  const strip = box('absolute flex items-center right-1 top-1/2',
    el('span', { class: 'flex items-center shrink-0' }, [el('svg')]),
    box('items-center hidden group-hover:flex', action(), action()));
  for (const button of strip.querySelectorAll('button')) {
    button.addEventListener('click', () => assert.fail('clicked host action for ' + id));
  }
  const node = box('', box('relative group rounded-lg', main, strip));
  node.setAttribute('data-session-id', id);
  main.dispatchEvent = node.dispatchEvent = dispatchMouse;
  main.addEventListener('contextmenu', event => menus.push(event));
  main.addEventListener('click', () => opened.push(main));
  return node;
}
function mount(ids) {
  const list = el('div', {}, ids.map(row));
  const section = el('div', { 'data-pinned-section': 'true' }, [el('header'), list]);
  root.appendChild(section);
  return { list, section };
}
const panel = () => document.querySelector('#mmx-super-pins');
const summary = () => document.getElementById('mmx-running-summary');
function checkSummary(anchor) {
  assert.equal(document.querySelectorAll('#mmx-running-summary').length, 1);
  assert.ok(summary().nextSibling === anchor, 'summary must immediately precede the first pinned section');
}
const star = (parent, id) => {
  const buttons = parent.querySelectorAll('[data-mmx-super-toggle="' + id + '"]');
  assert.equal(buttons.length, 1, 'expected one star for ' + id);
  buttons[0].dispatch('click', { isTrusted: true });
  settle();
  assert.equal(opened.length, 0, 'star click opened a session');
};
// Give only the simulated panel distinct row bounds. Drop just past the
// target midpoint when moving down, just before it when moving up.
function drag(from, to, mode = 'drop') {
  const rows = panel().querySelectorAll('[data-mmx-super-id]');
  const rect = (top, height) => ({ top, bottom: top + height, left: 0, right: 200, width: 200, height });
  panel().getBoundingClientRect = () => rect(0, 30 + rows.length * 30);
  rows.forEach((row, i) => { row.getBoundingClientRect = () => rect(30 + i * 30, 30); });
  const button = rows[from].querySelectorAll('button')[mode === 'star' ? 1 : 0];
  let captured;
  button.setPointerCapture = id => { captured = id; };
  button.releasePointerCapture = id => { if (captured === id) captured = undefined; };
  const start = 45 + from * 30;
  const end = mode === 'tap' ? start + 2 : 45 + to * 30 + (to < from ? -8 : 8);
  const send = (type, clientY, clientX = 50) => button.dispatch(type, {
    isTrusted: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0,
    buttons: type === 'pointerdown' || type === 'pointermove' ? 1 : 0,
    currentTarget: button, clientX, clientY, detail: type === 'click' ? 1 : 0,
  });
  const host = [...list.children];
  const writes = pinWrites;
  // Pointer capture keeps event.target on the source. The visible element
  // under the cursor can change after the last move, even at the same point.
  const x = mode !== 'tap' && to % 2 ? 185 : 50;
  let releasing = false;
  document.elementFromPoint = (clientX, clientY) => {
    if (releasing && mode === 'clipped') return list.querySelector('button');
    if (releasing && mode === 'empty') return null;
    if (clientX < 0 || clientX >= 200) return null;
    const row = rows[Math.floor(clientY / 30) - 1];
    return row?.querySelectorAll('button')[clientX >= 170 ? 1 : 0] ?? null;
  };
  try {
    send('pointerdown', start, mode === 'star' ? 185 : 50);
    assert.equal(captured, mode === 'star' ? undefined : 1);
    send('pointermove', end, x);
    if (mode === 'clipped' || mode === 'empty') {
      assert.ok(rows[to].hasAttribute('data-mmx-drop'), 'target initially visible');
    }
    if (mode === 'escape') windowEvents.dispatch('keydown', { key: 'Escape' });
    if (mode === 'blur') windowEvents.dispatch('blur');
    if (mode === 'dispose') {
      window.__mmxStatus.dispose();
      assert.equal(captured, undefined);
    }
    releasing = true;
    if (mode === 'pointercancel' || mode === 'lostpointercapture') send(mode, end, x);
    else {
      send('pointerup', end, mode === 'outside' ? 250 : x);
      if (mode !== 'star') send('click', end, x);
    }
  } finally {
    delete document.elementFromPoint;
  }
  if (mode !== 'drop' || from === to) assert.equal(pinWrites, writes, 'unexpected save for ' + mode);
  assert.equal(captured, undefined);
  assert.equal(document.querySelector('[data-mmx-dragging],[data-mmx-drop]'), null);
  settle();
  assert.ok(host.length === list.children.length && host.every((row, i) => list.children[i] === row), 'host changed');
  assert.equal(opened.length, mode === 'tap' ? 1 : 0, 'unexpected open count for ' + mode);
}
let { list, section } = mount(['a', 'b', 'c']);
function check(ids) {
  assert.equal(document.querySelectorAll('#mmx-super-pins').length, 1);
  checkSummary(panel());
  assert.ok(panel().nextSibling === section, 'panel must immediately precede pinned section');
  const items = panel().querySelectorAll('[data-mmx-super-id]');
  assert.deepEqual(items.map(n => n.getAttribute('data-mmx-super-id')), ids);
  assert.equal(document.querySelectorAll('[data-mmx-super-id]').length, ids.length);
  assert.equal(panel().querySelectorAll('[data-mmx-super-toggle]').length, ids.length);
  for (const btn of panel().querySelectorAll('[data-mmx-super-toggle]')) {
    assert.equal(btn.querySelector('svg'), null, 'panel remove button must not have svg');
    assert.equal(btn.textContent, '取消');
  }
  const hosts = new Map(list.children.map(n => [n.getAttribute('data-session-id'), n]));
  for (const [id, host] of hosts) {
    assert.equal(host.getAttribute('data-mmx-super-source'), ids.includes(id) ? id : null);
  }
  for (const item of items) hosts.set(item.getAttribute('data-mmx-super-id'), item);
  assert.equal(document.querySelectorAll('[data-mmx-super-toggle]').length, hosts.size);
  for (const [id, host] of hosts) {
    const stars = document.querySelectorAll('[data-mmx-super-toggle="' + id + '"]');
    assert.equal(stars.length, 1, 'one star globally for ' + id);
    assert.ok(host.contains(stars[0]) && !stars[0].disabled, 'misplaced or disabled star for ' + id);
    if (!host.hasAttribute('data-mmx-super-id')) assert.ok(stars[0].querySelector('svg'), 'ordinary star must keep svg for ' + id);
  }
}
function openPinMenu(id, fromSuper, source = list.querySelector('[data-session-id="' + id + '"]')) {
  function send(target, type, trusted = true, key = 'Enter') {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true,
      button: type === 'contextmenu' ? 2 : 0, key: type === 'keydown' ? key : undefined });
    event.isTrusted = trusted;
    return dispatchMouse.call(target, event);
  }
  const main = source.querySelector('[data-shortcut-session-target]');
  const action = { label: list.contains(source) ? '取消置顶' : '置顶', onClick: () => source.remove() };
  const owner = fiber({ props: { menu: [action] } });
  attachFiber(main, fiber({ tag: 5, name: 'button', parent: owner }));
  function mountMenu() {
    const label = el('div', { class: 'matrix-menu-item' }, [el('span', { text: action.label })]);
    const item = el('li', { class: 'ant-dropdown-menu-item', role: 'menuitem' }, [label]);
    const menu = el('ul', { class: 'ant-dropdown-menu' }, [item]);
    attachFiber(menu, fiber({ tag: 5, name: 'ul', parent: owner }));
    item.addEventListener('click', () => action.onClick());
    item.addEventListener('keydown', ev => { if (ev.key === 'Enter') action.onClick(); });
    root.appendChild(menu);
    settle();
    return menu;
  }
  if (fromSuper) contextMenu(id, 'title');
  else {
    send(main, 'contextmenu');
    assert.equal(menus.pop()?.target, main);
  }
  return { source, send, mountMenu };
}

const promoteLabel = '加入超级置顶';
function itemsNamed(menu, text) {
  return Array.from(menu.querySelectorAll('[role="menuitem"]')).filter(item => item.textContent.trim() === text);
}

function remountMenu(menu, mountMenu, gap) {
  menu.remove();
  if (gap) {
    window.__mmxStatus.refresh({});
    settle();
  }
  return mountMenu(); // Same owner and action, no second right click.
}

function unpinFromMenu(id, fromSuper, via = 'menu') {
  const { source, send, mountMenu } = openPinMenu(id, fromSuper);
  let menu = mountMenu();
  if (via === 'remount' || via === 'gap') {
    assert.match(menu.textContent, /取消超级置顶/, 'first popup before host remount');
    menu = remountMenu(menu, mountMenu, via === 'gap');
    window.__mmxStatus.refresh({});
    settle();
  }
  assert.equal(itemsNamed(menu, promoteLabel).length, fromSuper ? 0 : 1);
  const text = fromSuper ? '取消超级置顶' : '取消置顶';
  const [cancel] = itemsNamed(menu, text);
  assert.ok(cancel, via + ' expected ' + text + ', got ' + menu.textContent);
  const target = cancel.querySelector('.matrix-menu-item') || cancel;
  if (fromSuper) {
    const saved = storage.get(key);
    assert.equal(send(target, 'click', false), false, 'block synthetic unpin');
    settle();
    assert.ok(source.isConnected);
    assert.equal(storage.get(key), saved);
    check(JSON.parse(saved));
    assert.equal(send(target, via === 'enter' ? 'keydown' : 'click'), false, 'intercept host unpin');
  } else send(target, 'click');
  assert.equal(list.contains(source), fromSuper, 'only native unpin removes the ordinary pin');
  menu.remove();
  settle();
}
function contextMenu(id, part, trusted = true, forward = trusted) {
  const item = panel().querySelector('[data-mmx-super-id="' + id + '"]');
  const target = item.querySelectorAll('button').find(b => b.hasAttribute('data-mmx-super-toggle') === (part === 'star'));
  const main = list.querySelector('[data-shortcut-session-target="' + id + '"]');
  const saved = storage.get(key), writes = pinWrites, host = [];
  const record = event => host.push(event);
  list.addEventListener('contextmenu', record);
  const init = { bubbles: true, cancelable: true, button: 2, buttons: 2,
    clientX: part === 'star' ? 193 : 47, clientY: id === 'a' ? 81 : 117, screenX: 533, screenY: 254 };
  const event = new MouseEvent('contextmenu', init);
  event.isTrusted = trusted;
  const chain = window.__mmxStatus.topmostDiag().chain;
  dispatchMouse.call(target, event);
  // Stale rows are mid-update. Let the existing host test finish the update.
  if (forward || !trusted) settle();
  list.removeEventListener('contextmenu', record);
  assert.equal(opened.length, 0, 'contextmenu opened a session');
  assert.equal(pinWrites, writes);
  assert.equal(storage.get(key), saved);
  if (forward || !trusted) check(JSON.parse(saved));
  const label = id + ' ' + part + ' contextmenu';
  assert.equal(window.__mmxStatus.topmostDiag().chain - chain, Number(forward), label + ' menu chains');
  assert.equal(menus.length, Number(forward), label + ' on original button');
  assert.equal(host.length, Number(forward), label + ' at host');
  if (forward) {
    const received = menus.pop();
    assert.ok(received === host[0] && received.target === main, label + ' wrong session or event');
    for (const [name, value] of Object.entries(init)) assert.equal(received[name], value, label + ' ' + name);
  }
}
function open(id, expected = list.querySelector('[data-session-id="' + id + '"]')) {
  const item = panel().querySelector('[data-mmx-super-id="' + id + '"]');
  const titles = item.querySelectorAll('button').filter(b => !b.hasAttribute('data-mmx-super-toggle'));
  assert.equal(titles.length, 1);
  const button = expected?.querySelector('button[data-shortcut-session-target]');
  if (button) assert.equal(titles[0].textContent, 'Session ' + id);
  titles[0].dispatch('click', { isTrusted: true });
  settle();
  assert.equal(opened.length, button ? 1 : 0);
  if (button) assert.ok(opened.pop() === button, 'opened stale or wrong button');
}
try {
  inject();
  check([]);
  star(list, 'a');
  check(['a']);
  star(panel(), 'a');
  check([]);
  const order = ['c', 'a', 'b'];
  for (const [i, id] of order.entries()) {
    star(list, id);
    check(order.slice(0, i + 1));
    open(id);
  }
  assert.ok(storage.has(key));
  {
    const sourceButton = () => list.querySelector('[data-shortcut-session-target="a"]');
    const liveRow = () => panel().querySelector('[data-mmx-super-id="a"]');
    const original = liveRow();
    const sourceClass = sourceButton().getAttribute('class');
    const selected = 'bg-bg_interaction_tertiary_hover';
    for (const [bucket, agents] of [['running', 1], ['waiting', 1], [null, 0], ['error', 0]]) {
      for (const active of [false, true]) {
        const variant = active ? selected : 'hover:' + selected;
        sourceButton().setAttribute('class', sourceClass + ' ' + variant);
        window.__mmxStatus.refresh(bucket ? { a: bucket } : {}, [], [], agents);
        settle();
        const label = (bucket || 'idle') + (active ? ' selected' : ' hover variant only');
        const current = liveRow();
        assert.ok(sourceButton().classList.contains(variant), label + ' keeps the host class');
        assert.equal(current, original, label + ' keeps the same super pin');
        assert.equal(current.classList.contains('mmx-super-active'), active, label);
        for (const status of ['running', 'waiting', 'error']) {
          assert.equal(current.classList.contains('mmx-super-' + status), status === bucket, label + ': ' + status);
        }
      }
    }
    sourceButton().setAttribute('class', sourceClass);
    window.__mmxStatus.refresh({}, [], [], 0);
    settle();
  }
  contextMenu('a', 'title', false);
  contextMenu('a', 'title');
  contextMenu('a', 'star');
  // The host closes the menu on Escape. Star activation keys stay local.
  const hostKeys = [];
  const recordKey = event => hostKeys.push(event.key);
  root.addEventListener('keydown', recordKey);
  document.activeElement = panel().querySelector('[data-mmx-super-toggle="a"]');
  for (const key of ['Escape', 'Enter', ' ']) {
    document.activeElement.dispatch('keydown', { key, bubbles: true, isTrusted: true });
  }
  delete document.activeElement;
  root.removeEventListener('keydown', recordKey);
  assert.deepEqual(hostKeys, ['Escape'], 'only Escape should reach the host from the focused star');
  contextMenu('b', 'title');
  list.insertBefore(row('d'), list.firstElementChild);
  settle();
  check(order);
  const outside = row('outside');
  root.appendChild(outside);
  const otherMenu = openPinMenu('outside', false, outside).mountMenu();
  assert.equal(itemsNamed(otherMenu, promoteLabel).length, 0);
  otherMenu.remove();
  outside.remove();
  for (const [key, gap] of [[null, false], [null, true], ['Enter'], [' ']]) {
    const { source, send, mountMenu } = openPinMenu('d', false);
    let menu = mountMenu();
    const labels = menu.querySelectorAll('[role="menuitem"]').map(item => item.textContent.split('（')[0]);
    assert.ok(labels.includes('到最顶') && labels.includes('永久置顶到最顶'), menu.textContent);
    assert.equal(itemsNamed(menu, promoteLabel).length, 1, 'ordinary pin offers one ' + promoteLabel);
    if (!key) menu = remountMenu(menu, mountMenu, gap);
    for (const text of ['取消置顶', promoteLabel]) {
      assert.equal(itemsNamed(menu, text).length, 1, (gap ? 'gap' : 'menu') + ' expected one ' + text);
    }
    const [item] = itemsNamed(menu, promoteLabel);
    const writes = pinWrites;
    const activate = trusted => send(item, key ? 'keydown' : 'click', trusted, key);
    if (key) {
      document.activeElement = itemsNamed(menu, '取消置顶')[0];
      activate(true);
      settle();
      assert.equal(pinWrites, writes, 'unfocused menu item must not promote');
      document.activeElement = item;
    }
    activate(false);
    settle();
    assert.equal(pinWrites, writes);
    check(order);
    activate(true);
    settle();
    assert.equal(pinWrites, writes + 1);
    assert.ok(list.contains(source));
    check([...order, 'd']);
    activate(true);
    settle();
    assert.equal(pinWrites, writes + 1);
    check([...order, 'd']);
    delete document.activeElement;
    menu.remove();
    unpinFromMenu('d', true);
    check(order);
  }
  const stableBar = summary();
  const observer = new observers.MutationObserver(records => {
    for (const record of records) {
      assert.ok(![...record.addedNodes, ...record.removedNodes].includes(stableBar), 'summary moved during refresh');
    }
  });
  observer.observe(root, { childList: true });
  const rows = list.children, cases = new Set();
  for (const a of rows) for (const b of rows) if (a !== b) {
    for (const c of rows) if (c !== a && c !== b) {
      for (const n of [a, b, c]) list.appendChild(n);
      settle();
      check(order);
      for (let mask = 0; mask < 16; mask++) {
        const running = rows.filter((_, i) => mask & (1 << i));
        const status = Object.fromEntries(running.map(n => [n.getAttribute('data-session-id'), 'running']));
        window.__mmxStatus.refresh(status);
        settle();
        assert.equal(list.querySelectorAll('[data-mmx-bucket="running"]').length, running.length);
        check(order);
        cases.add(list.children.map(n => n.getAttribute('data-session-id')).join('') + ':' + mask);
      }
    }
  }
  observer.disconnect();
  assert.ok(summary() === stableBar);
  assert.equal(cases.size, 384);
  const lost = list.querySelector('[data-session-id="c"]');
  const beforeRemount = Object.fromEntries([...list.querySelectorAll('[data-session-id]')]
    .map(n => [n.getAttribute('data-session-id'), n.querySelector('[data-mmx-dot]')?.getAttribute('data-mmx-bucket')])
    .filter(([, bucket]) => bucket));
  const checkLiveSummary = (phase, copies) => {
    for (const bucket of ['running', 'waiting']) {
      window.__mmxStatus.refresh({ c: bucket });
      settle();
      const bar = summary();
      const live = panel().querySelector('[data-mmx-super-id="c"]');
      const wait = bar.querySelector('[data-mmx-wait]');
      const run = [...bar.querySelectorAll('span')].find(span => span.textContent.includes('个运行中'));
      assert.equal(root.querySelectorAll('[data-session-id="c"]').length, copies, phase + ': host row copies');
      assert.ok(live?.classList.contains('mmx-super-' + bucket), phase + ': visible super pin is ' + bucket);
      assert.notEqual(bar.getAttribute('data-mmx-empty'), '1', phase + ': ' + bucket + ' summary is visible');
      assert.equal(run?.querySelector('b')?.textContent, bucket === 'running' ? '1' : '0', phase + ': running count');
      assert.equal(wait.querySelector('b').textContent, bucket === 'waiting' ? '1' : '0', phase + ': waiting count');
      if (bucket === 'waiting') assert.notEqual(wait.style.display, 'none', phase + ': waiting segment is visible');
    }
  };
  lost.remove();
  settle();
  check(order);
  open('c');
  checkLiveSummary('source absent', 0);
  const grouped = root.appendChild(row('c'));
  settle();
  open('c', grouped);
  list.appendChild(row('c'));
  settle();
  open('c');
  checkLiveSummary('source remounted', 2);
  grouped.remove();
  window.__mmxStatus.refresh(beforeRemount);
  settle();

  // The pinned section disappears, but its sidebar and one grouped copy survive.
  const before = root.insertBefore(el('header'), summary());
  const remaining = row('b');
  const project = root.appendChild(el('div', { class: 'group' }, [remaining]));
  settle();
  check(order);
  section.remove();
  settle();
  assert.ok(panel(), 'same sidebar still has a grouped source');
  assert.ok(before.nextSibling === summary() && summary().nextSibling === panel() && panel().nextSibling === project, 'panel moved');
  assert.deepEqual(document.querySelectorAll('[data-mmx-super-id]').map(n => n.getAttribute('data-mmx-super-id')), order);
  assert.deepEqual(JSON.parse(storage.get(key)), order);
  open('b', remaining);
  star(panel(), 'b');
  assert.deepEqual(JSON.parse(storage.get(key)), ['c', 'a']);
  ({ list, section } = mount(['b', 'a', 'c']));
  settle();
  check(['c', 'a']);
  star(list, 'b');
  check(order);
  open('b');

  // Both sources vanish for a frame. Only the same grouped copy returns later.
  root.insertBefore(before, summary());
  const after = root.appendChild(el('footer'));
  settle();
  check(order);
  assert.ok(before.nextSibling === summary() && section.nextSibling === after);
  project.remove();
  section.remove();
  settle();
  assert.ok(!panel() && before.nextSibling === after, 'empty frame must hide the old panel');
  assert.doesNotMatch(root.textContent, /Session [abc]/);
  root.appendChild(project);
  settle();
  assert.ok(panel(), 'late grouped source must restore the panel without refresh');
  assert.ok(before.nextSibling === summary() && summary().nextSibling === panel() && panel().nextSibling === after, 'lost original slot');
  assert.deepEqual(document.querySelectorAll('[data-mmx-super-id]').map(n => n.getAttribute('data-mmx-super-id')), order);
  open('b', remaining);
  project.remove();
  before.remove();
  after.remove();
  settle();
  assert.ok(!panel());
  const unrelated = root.appendChild(row('unrelated'));
  settle();
  assert.ok(!panel());
  assert.doesNotMatch(root.textContent, /Session [abc]/);
  unrelated.remove();
  inject();
  ({ list, section } = mount(['b', 'c', 'a']));
  settle();
  check(order);
  open('c');
  inject();
  check(order);
  star(panel(), 'a');
  check(['c', 'b']);
  inject();
  check(['c', 'b']);
  star(list, 'a');
  check(['c', 'b', 'a']);
  const recycled = list.firstElementChild;
  recycled.setAttribute('data-session-id', 'e');
  const main = recycled.querySelector('button[data-shortcut-session-target]');
  main.setAttribute('data-shortcut-session-target', 'e');
  contextMenu('b', 'title', true, false);
  main.querySelector('span.flex-1.truncate').textContent = 'Session e';
  list.appendChild(row('b'));
  settle();
  check(['c', 'b', 'a']);
  open('b');
  star(recycled, 'e');
  check(['c', 'b', 'a', 'e']);
  open('e');
  main.remove();
  contextMenu('e', 'star', true, false);
  settle();
  open('e'); // only unrelated host actions remain
  recycled.remove();
  list.appendChild(row('e'));
  settle();
  open('e');
  // Chain moves so every drag starts from the last persisted order.
  const expected = ['c', 'b', 'a', 'e'];
  for (const from of expected.keys()) for (const to of expected.keys()) {
    const [moved] = expected.splice(from, 1);
    expected.splice(to, 0, moved);
    drag(from, to);
    check(expected);
    assert.deepEqual(JSON.parse(storage.get(key)), expected, 'saved order ' + from + ' -> ' + to);
    list.appendChild(list.firstElementChild);
    window.__mmxStatus.refresh({ [moved]: 'running' });
    settle();
    check(expected);
    inject();
    check(expected);
  }
  for (const mode of ['pointercancel', 'lostpointercapture', 'escape', 'blur', 'outside', 'dispose', 'star', 'tap', 'clipped', 'empty']) {
    drag(0, 3, mode);
    if (mode === 'dispose') inject();
    if (mode === 'tap') assert.equal(opened.pop().getAttribute('data-shortcut-session-target'), expected[0]);
    check(expected);
    assert.deepEqual(JSON.parse(storage.get(key)), expected);
  }
  const save = window.localStorage.setItem;
  window.localStorage.setItem = () => { throw new Error('storage full'); };
  drag(0, 3);
  assert.match(panel().textContent, /未能保存|无法保存|保存失败/);
  assert.deepEqual(JSON.parse(storage.get(key)), expected);
  window.localStorage.setItem = save;

  window.MutationObserver = observers.MutationObserver;
  list.appendChild(row('d'));
  storage.set(key, JSON.stringify(['e', 'a', 'b']));
  inject();
  unpinFromMenu('d', false);
  assert.equal(list.querySelector('[data-session-id="d"]'), null, 'ordinary unpin reaches host');
  const original = [...list.children];
  for (const via of ['star', 'menu', 'enter', 'gap', 'remount']) {
    check(['e', 'a', 'b']);
    if (via === 'star') star(panel(), 'a');
    else unpinFromMenu('a', true, via);
    for (const refresh of [false, true]) {
      if (refresh) inject();
      assert.ok(original.length === list.children.length && original.every((n, i) => list.children[i] === n),
        via + ' must preserve original pinned rows and order');
      check(['e', 'b']);
      assert.equal(list.querySelector('[data-mmx-super-toggle="a"]').getAttribute('aria-pressed'), 'false');
      assert.deepEqual(JSON.parse(storage.get(key)), ['e', 'b']);
    }
    if (via !== 'remount') {
      star(list, 'a');
      drag(2, 1);
    }
  }

  // In-place rename: the host keeps its own controlled input in the pinned row;
  // the super row only pins that row as a fixed overlay and hides the copy.
  {
    storage.set(key, JSON.stringify(['x', 'y']));
    list.appendChild(row('x'));
    list.appendChild(row('y'));
    inject();
    const item = id => panel().querySelector('[data-mmx-super-id="' + id + '"]');
    const source = id => list.querySelector('[data-session-id="' + id + '"]');
    const titleBtn = id => item(id).querySelectorAll('button').find(b => !b.hasAttribute('data-mmx-super-toggle'));
    const hostEdit = (rowNode, value) => {
      const saved = rowNode.firstElementChild;
      for (const c of [...rowNode.childNodes]) rowNode.removeChild(c);
      rowNode.setAttribute('class', 'w-full h-[30px]');
      const wrap = el('div', { class: 'flex h-full items-center pl-2 pr-0.5' });
      const inner = el('div', { class: 'flex min-w-0 flex-1 items-center gap-2 mr-2' });
      const input = el('input', { class: 'desktop-text-ui-body h-6 min-w-0 flex-1' });
      input.value = value;
      const state = { input, wrap, inner, saved, focus: 0, select: 0, keys: [], composing: false, blur: 0 };
      input.focus = () => { state.focus++; document.activeElement = input; };
      input.select = () => { state.select++; };
      input.addEventListener('keydown', ev => state.keys.push(ev.key));
      input.addEventListener('compositionstart', () => { state.composing = true; });
      input.addEventListener('compositionend', () => { state.composing = false; });
      input.addEventListener('blur', () => { state.blur++; });
      inner.appendChild(input); wrap.appendChild(inner); rowNode.appendChild(wrap);
      return state;
    };
    const mainX = source('x').querySelector('[data-shortcut-session-target]');
    const details = [];
    mainX.addEventListener('click', ev => details.push(ev.detail));
    opened.length = 0;
    titleBtn('x').dispatch('click', { isTrusted: true, detail: 1 });
    settle();
    assert.equal(opened.length, 1, 'first click of double-click selects the session');
    details.length = 0; opened.length = 0;
    titleBtn('x').dispatch('click', { isTrusted: true, detail: 2 });
    settle();
    assert.deepEqual(details, [1, 2], 'double click dispatches host rename click sequence');
    assert.equal(opened.length, 2, 'host source trigger received both clicks');
    assert.equal(source('x').querySelector('input'), null, 'plugin does not start a fake editor');
    opened.length = 0;
    contextMenu('x', 'title');
    assert.equal(opened.length, 0, 'context menu rename path does not activate the session');
    // Host menu rename and double click both end in the same host rename state.
    const rowX = source('x');
    const savedX = rowX.firstElementChild;
    const mainSpanX = mainX.querySelector('span.flex-1.truncate');
    window.__mmxStatus.refresh({ x: 'running' });
    settle();
    assert.equal(item('x').className, 'mmx-super-running');
    const editX = hostEdit(rowX, 'Draft x');
    document.activeElement = null;
    item('x').getBoundingClientRect = () => ({ left: 8, top: 245, width: 262, height: 30, right: 270, bottom: 275 });
    window.__mmxStatus.refresh({ x: 'running' });
    settle();
    assert.equal(item('x').getAttribute('data-mmx-super-editing'), '');
    assert.equal(panel().getAttribute('data-mmx-super-renaming'), 'x');
    assert.equal(rowX.getAttribute('data-mmx-super-editing-row'), '');
    assert.equal(rowX.getAttribute('data-mmx-super-source'), 'x', 'source stays hidden outside the overlay');
    assert.equal(rowX.style.position, 'fixed');
    assert.equal(rowX.style.left, '8px');
    assert.equal(rowX.style.top, '245px');
    assert.equal(rowX.style.width, '262px');
    assert.equal(rowX.style.height, '30px');
    assert.equal(editX.input.parentElement, editX.inner, 'native input stays in host parent');
    assert.equal(rowX.querySelector('input'), editX.input);
    assert.equal(editX.input.value, 'Draft x');
    assert.equal(editX.focus, 1);
    assert.equal(editX.select, 1);
    assert.equal(document.activeElement, editX.input);
    assert.equal(item('x').className, 'mmx-super-running', 'styling preserved while editing');
    assert.equal(item('x').hasAttribute('data-mmx-super-fallback'), false);
    assert.ok(item('x').querySelector('button[data-mmx-super-toggle]'), 'star survives editing');
    editX.input.dispatch('compositionstart');
    editX.input.dispatch('keydown', { key: 'Enter', isComposing: true });
    editX.input.dispatch('compositionend');
    editX.input.dispatch('keydown', { key: 'Escape' });
    editX.input.dispatch('blur');
    assert.deepEqual(editX.keys, ['Enter', 'Escape'], 'native key handlers still receive events');
    assert.equal(editX.composing, false);
    assert.equal(editX.blur, 1, 'native blur still reaches host');
    // Scroll and resize follow the super item without touching focus.
    item('x').getBoundingClientRect = () => ({ left: 8, top: 200, width: 262, height: 30, right: 270, bottom: 230 });
    windowEvents.dispatch('scroll');
    assert.equal(rowX.style.top, '200px');
    assert.equal(editX.focus, 1);
    // Same-id edit in the ordinary area must not be captured by the super row.
    const grouped = root.appendChild(row('x'));
    for (const c of [...grouped.childNodes]) grouped.removeChild(c);
    const groupedInput = el('input', { class: 'host-rename' });
    grouped.appendChild(groupedInput);
    window.__mmxStatus.refresh({ x: 'running' });
    settle();
    assert.equal(groupedInput.parentElement, grouped, 'ordinary same-id editor stays put');
    assert.equal(grouped.hasAttribute('data-mmx-super-editing-row'), false);
    assert.equal(rowX.style.top, '200px', 'super editor unchanged by ordinary row');
    grouped.remove();
    settle();
    // Host finishes the rename; the row returns to its normal hidden button.
    for (const c of [...rowX.childNodes]) rowX.removeChild(c);
    rowX.removeAttribute('class');
    mainSpanX.textContent = 'Renamed x';
    rowX.appendChild(savedX);
    window.__mmxStatus.refresh({});
    settle();
    assert.equal(item('x').hasAttribute('data-mmx-super-editing'), false);
    assert.equal(panel().hasAttribute('data-mmx-super-renaming'), false);
    assert.equal(rowX.hasAttribute('data-mmx-super-editing-row'), false);
    assert.equal(rowX.style.position, '');
    assert.equal(rowX.style.top, '');
    assert.equal(rowX.getAttribute('data-mmx-super-source'), 'x');
    assert.equal(titleBtn('x').textContent, 'Renamed x');
    assert.equal(editX.focus, 1);
    // Source row rebuilt while editing: stale state clears, new row is adopted.
    const rowY = source('y');
    const editY = hostEdit(rowY, 'Draft y');
    item('y').getBoundingClientRect = () => ({ left: 8, top: 275, width: 262, height: 30, right: 270, bottom: 305 });
    window.__mmxStatus.refresh({});
    settle();
    assert.equal(item('y').getAttribute('data-mmx-super-editing'), '');
    assert.equal(rowY.getAttribute('data-mmx-super-editing-row'), '');
    const rowY2 = row('y');
    list.insertBefore(rowY2, rowY);
    rowY.remove();
    const editY2 = hostEdit(rowY2, 'Draft y2');
    item('y').getBoundingClientRect = () => ({ left: 8, top: 275, width: 262, height: 30, right: 270, bottom: 305 });
    window.__mmxStatus.refresh({});
    settle();
    assert.equal(item('y').getAttribute('data-mmx-super-editing'), '');
    assert.equal(rowY2.getAttribute('data-mmx-super-editing-row'), '');
    assert.equal(rowY2.style.top, '275px');
    assert.equal(editY2.focus, 1);
    assert.equal(rowY.hasAttribute('data-mmx-super-editing-row'), false, 'replaced row cleaned');
    assert.equal(rowY.querySelector('input'), editY.input);
    // Disposing mid-edit leaves the host's native input in its own row.
    window.__mmxStatus.dispose();
    settle();
    assert.equal(rowY2.hasAttribute('data-mmx-super-editing-row'), false);
    assert.equal(rowY2.style.position, '');
    assert.equal(rowY2.querySelector('input'), editY2.input);
    assert.equal(document.querySelector('#mmx-super-pins'), null);
    rowY2.remove();
    rowX.remove();
    storage.set(key, JSON.stringify(['e', 'b']));
    inject();
    check(['e', 'b']);
  }

  // Cancelling the super pin is also valid when the native row is grouped.
  // Model the current host's three-argument pin callback and its RAW order.
  {
    const kept = 'mvs_kept', missing = 'mvs_missing', other = 'mvs_other', late = 'mvs_late';
    const delayed = row(late);
    const grouped = row(other);
    const nestedAgent = grouped.appendChild(row(late));
    const sections = root.appendChild(el('div', { 'data-testid': 'sidebar-sections' }));
    const pinnedBlock = sections.appendChild(el('div', { 'data-sidebar-block-id': 'pinned' }));
    pinnedBlock.appendChild(section);
    const scope = sections.appendChild(el('div', { 'data-sidebar-block-id': 'projects' }, [row(kept), row(missing), grouped, delayed]));
    // The old render can still display a super item as its source remounts.
    // Only the sibling project rows carry the usable host callback.
    pinnedBlock.appendChild(row(missing));
    pinnedBlock.appendChild(row(late));
    const hidden = list.appendChild(row(kept));
    hidden.style.display = 'none';
    const ref = id => ({ type: 'session', id });
    let order = [ref(other), ref(kept)];
    const calls = [];
    const host = {
      getSessionInfo(id) { return { id }; },
      pinSession(id, pinned, index) { calls.push([id, pinned, index]); return true; },
    };
    const reactRoot = fiber({ tag: 3 });
    reactRoot.stateNode = { current: reactRoot };
    const attach = node => {
      const snapshot = order;
      function handlePinSession(id, pinned, index) {
        assert.equal(snapshot, order, 'must read the current host order');
        assert.ok(host.getSessionInfo(id));
        assert.equal(pinned, true, 'must explicitly pin, never toggle');
        const next = snapshot.filter(item => item.id !== id);
        next.splice(index, 0, ref(id));
        commit(next);
        return host.pinSession(id, pinned, index);
      }
      const noop = () => {};
      const hooks = { memoizedState: [handlePinSession, [() => false, snapshot, 'local', {}, noop, noop, noop]] };
      attachFiber(node, fiber({ parent: fiber({ hooks, parent: reactRoot }) }));
    };
    function commit(next) {
      order = next;
      for (const node of [...scope.children, hidden, nestedAgent]) if (node !== delayed || node.hasHost) attach(node);
    }
    commit(order);
    storage.set(key, JSON.stringify([kept, missing, late]));
    inject();
    star(panel(), kept);
    assert.deepEqual(order.map(item => item.id), [other, kept], 'hidden native duplicate stays in its slot');
    assert.equal(hidden.hasAttribute('data-mmx-super-source'), false, 'native row is restored');
    assert.deepEqual(calls, [], 'already pinned must never write to the host');
    star(panel(), missing);
    assert.deepEqual(JSON.parse(storage.get(key)), [late], 'super removal is persisted immediately');
    assert.deepEqual(calls, [[missing, true, 0]], 'missing native pin is added exactly once');
    assert.deepEqual(order.map(item => item.id), [missing, other, kept], 'other pins keep their relative order');
    await Promise.resolve();
    settle();
    star(panel(), late);
    assert.deepEqual(JSON.parse(storage.get(key)), [], 'super removal persists while the host is unavailable');
    assert.equal(calls.length, 1, 'a nested duplicate cannot provide the host write capability');
    delayed.hasHost = true;
    attach(delayed);
    const payload = { startedAtMs: 1, observedAtMs: 3, available: true, sequence: 1,
      candidates: [{ id: late, createdAtMs: 2 }] };
    window.__mmxStatus.refresh({}, payload);
    window.__mmxStatus.refresh({}, payload);
    assert.deepEqual(calls, [[missing, true, 0], [late, true, 0]], 'overlap with a delivery shares one native pin');
    assert.deepEqual(window.__mmxStatus.refresh({}, payload).newMainSessions.acknowledged, [late]);
    await Promise.resolve();
    commit(order.filter(item => item.id !== late));
    window.__mmxStatus.refresh({}, payload);
    settle();
    assert.equal(calls.length, 2, 'manual unpin after confirmation is respected even on replay');
    root.appendChild(section);
    sections.remove();
    hidden.remove();
  }

  // Collapsed project rows may never mount while the user stays in this view.
  {
    const missing = 'mvs_collapsed', readOnly = 'mvs_readonly', blocked = 'mvs_blocked';
    const revoked = 'mvs_revoked', alien = 'mvs_alien', expired = 'mvs_expired', alreadyPinned = 'mvs_alreadyPinned';
    const sections = root.appendChild(el('div', { 'data-testid': 'sidebar-sections' }));
    sections.appendChild(section);
    const witness = sections.appendChild(row('mvs_witness'));
    const sameIdWithoutFiber = row(blocked);
    const calls = [];
    const reactRoot = fiber({ tag: 3 });
    reactRoot.stateNode = { current: reactRoot };
    const host = { getSessionInfo: id => ({ id }), pinSession: (...args) => (calls.push(args), true) };
    let order = [{ type: 'session', id: 'mvs_witness' }];
    const attach = (node, rollover = false) => {
      const snapshot = order;
      const probe = id => id === readOnly;
      const noop = () => {};
      function handlePinSession(id, pinned, slot) {
        assert.equal(snapshot, order, 'witness uses current order');
        assert.ok(host.getSessionInfo(id));
        if (!rollover) {
          order = snapshot.slice();
          order.splice(slot, 0, { type: 'session', id });
          attach(witness);
        }
        return host.pinSession(id, pinned, slot);
      }
      const hooks = { memoizedState: [handlePinSession, [probe, snapshot, 'local', {}, noop, noop, noop]] };
      attachFiber(node, fiber({ parent: fiber({ hooks, parent: reactRoot }) }));
    };
    attach(witness);
    let time = 20_000;
    globals.Date = class extends Date { static now() { return time; } };
    const refresh = (sequence, restoreEligible, available = true) => window.__mmxStatus.refresh({}, {
      startedAtMs: 1, observedAtMs: sequence + 1, sequence, available, candidates: [], restoreEligible,
    }).newMainSessions;
    storage.set(key, JSON.stringify([missing, readOnly, blocked, revoked, expired, alreadyPinned]));
    inject();
    refresh(1);
    star(panel(), missing);
    assert.deepEqual(refresh(2, [missing]).restoreRequested, [missing], 'an unsolicited response only causes a new request');
    assert.deepEqual(calls, [], 'cannot borrow a callback before this removal is requested');
    time += 9_000;
    assert.deepEqual(refresh(2, [missing]).restoreRequested, [missing], 'the same observation cannot authorise the restore');
    assert.deepEqual(calls, []);
    assert.equal(refresh(3, [alien, missing]).restoreRequested, undefined);
    assert.deepEqual(calls, [[missing, true, 0]], 'fresh daemon proof after 8s restores an unmounted project row');
    await Promise.resolve();
    settle();
    order = order.filter(item => item.id !== missing);
    attach(witness);
    refresh(4, [missing]);
    assert.equal(calls.length, 1, 'replay after success does not undo manual unpin');

    star(panel(), readOnly);
    star(panel(), blocked);
    assert.deepEqual(refresh(5).restoreRequested, [readOnly, blocked]);
    sections.appendChild(sameIdWithoutFiber);
    assert.deepEqual(refresh(6, [readOnly, blocked]).restoreRequested, [readOnly]);
    assert.equal(calls.length, 1, 'target read-only and mounted-but-unproven rows cannot borrow a callback');
    sameIdWithoutFiber.remove();
    const conflict = sections.appendChild(row('mvs_otherWitness'));
    attach(conflict, true);
    refresh(7);
    refresh(8, [blocked]);
    assert.equal(calls.length, 1, 'disagreeing live callbacks are refused');
    conflict.remove();
    star(panel(), revoked);
    refresh(9);
    const manual = list.appendChild(row(revoked));
    settle();
    star(list, revoked);
    manual.remove();
    refresh(10, [revoked, blocked], false);
    refresh(11, [revoked, blocked]);
    assert.equal(calls.length, 1, 'revoked requests and proof from before an unavailable delivery cannot write');
    star(panel(), alreadyPinned);
    order = [{ type: 'session', id: alreadyPinned }, ...order];
    attach(witness);
    refresh(12);
    assert.ok(!refresh(13, [alreadyPinned]).restoreRequested?.includes(alreadyPinned));
    assert.equal(calls.length, 1, 'a target already present in the live host order is left in place');
    star(panel(), expired);
    assert.ok(refresh(14).restoreRequested?.includes(expired));
    time += 31_000;
    assert.equal(refresh(15, [expired]).restoreRequested, undefined);
    assert.equal(calls.length, 1, 'expired requests cannot write even with a fresh positive response');
    delete globals.Date;
    root.appendChild(section);
    sections.remove();
  }

  for (const raw of ['{', '{}', '[null, 3, " ", ""]']) {
    storage.set(key, raw);
    inject();
    check([]);
  }
  storage.set(key, '["a","a",null,"b"]');
  inject();
  check(['a', 'b']);
  const fail = () => { throw new Error('storage unavailable'); };
  window.localStorage.getItem = window.localStorage.setItem = fail;
  inject();
  check([]);
  star(list, 'c');
  check(['c']);
  assert.match(panel().textContent, /未能保存|无法保存|保存失败/);
  open('c');
  star(panel(), 'c');
  check([]);
} finally {
  window.__mmxStatus?.dispose();
}
settle();
assert.equal(document.querySelectorAll('#mmx-super-pins,[data-mmx-super-id],[data-mmx-super-toggle],[data-mmx-super-source],[data-mmx-super-editing-row],[data-mmx-super-editing]').length, 0);
assert.equal(observers.live(), 0);
console.log('Super pins OK (16 drag pairs, hit testing, cancellation, 24 host orders × 16 running sets, remount, reinjection, removal, recycling, disposal)');
