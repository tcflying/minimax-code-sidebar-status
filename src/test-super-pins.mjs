// Offline behaviour test of the full shipped bootstrap, including its observers.
import assert from 'node:assert/strict';
import { buildBootstrapExpression } from './lib/page-script.mjs';
import { makeDom } from './testlib/fake-dom.mjs';

const { document, root, el, observers } = makeDom();
const frames = [], opened = [], storage = new Map();
const key = 'mmxStatusSuperPinsV1';
const window = {
  localStorage: {
    getItem: k => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k),
  },
  requestAnimationFrame: fn => frames.push(fn), cancelAnimationFrame() {},
  setTimeout() {}, clearTimeout() {}, setInterval() {}, clearInterval() {},
  addEventListener() {}, removeEventListener() {},
};
const globals = { window, document, ...window, MutationObserver: observers.MutationObserver,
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
function row(id) {
  // logs/superpin-layout/layout.json:6-8, without any pre-existing lock control.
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
  for (const button of strip.querySelectorAll('button')) {
    button.addEventListener('click', () => assert.fail('clicked host action for ' + id));
  }
  const node = box('', box('relative group rounded-lg', main, strip));
  node.setAttribute('data-session-id', id);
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
const star = (parent, id) => {
  const buttons = parent.querySelectorAll('[data-mmx-super-toggle="' + id + '"]');
  assert.equal(buttons.length, 1, 'expected one star for ' + id);
  buttons[0].dispatch('click', { isTrusted: true });
  settle();
  assert.equal(opened.length, 0, 'star click opened a session');
};
let { list, section } = mount(['a', 'b', 'c']);
function check(ids) {
  assert.equal(document.querySelectorAll('#mmx-super-pins').length, 1);
  assert.ok(panel().nextSibling === section, 'panel must immediately precede pinned section');
  const items = panel().querySelectorAll('[data-mmx-super-id]');
  assert.deepEqual(items.map(n => n.getAttribute('data-mmx-super-id')), ids);
  assert.equal(document.querySelectorAll('[data-mmx-super-id]').length, ids.length);
  assert.equal(panel().querySelectorAll('[data-mmx-super-toggle]').length, ids.length);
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
  const order = ['c', 'a', 'b'];
  for (const [i, id] of order.entries()) {
    star(list, id);
    check(order.slice(0, i + 1));
    open(id);
  }
  assert.ok(storage.has(key));
  list.insertBefore(row('d'), list.firstElementChild);
  settle();
  check(order);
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
  assert.equal(cases.size, 384);
  const lost = list.querySelector('[data-session-id="c"]');
  lost.remove();
  settle();
  check(order);
  open('c');
  const grouped = root.appendChild(row('c'));
  settle();
  open('c', grouped);
  list.appendChild(row('c'));
  settle();
  open('c');
  grouped.remove();

  // The pinned section disappears, but its sidebar and one grouped copy survive.
  const before = root.insertBefore(el('header'), panel());
  const remaining = row('b');
  const project = root.appendChild(el('div', { class: 'group' }, [remaining]));
  settle();
  check(order);
  section.remove();
  settle();
  assert.ok(panel(), 'same sidebar still has a grouped source');
  assert.ok(before.nextSibling === panel() && panel().nextSibling === project, 'panel moved');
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
  root.insertBefore(before, panel());
  const after = root.appendChild(el('footer'));
  settle();
  check(order);
  assert.ok(before.nextSibling === panel() && section.nextSibling === after);
  project.remove();
  section.remove();
  settle();
  assert.ok(!panel() && before.nextSibling === after, 'empty frame must hide the old panel');
  assert.doesNotMatch(root.textContent, /Session [abc]/);
  root.appendChild(project);
  settle();
  assert.ok(panel(), 'late grouped source must restore the panel without refresh');
  assert.ok(before.nextSibling === panel() && panel().nextSibling === after, 'lost original slot');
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
  main.querySelector('span.flex-1.truncate').textContent = 'Session e';
  list.appendChild(row('b'));
  settle();
  check(['c', 'b', 'a']);
  open('b');
  star(recycled, 'e');
  check(['c', 'b', 'a', 'e']);
  open('e');
  main.remove();
  settle();
  open('e'); // only unrelated host actions remain
  recycled.remove();
  list.appendChild(row('e'));
  settle();
  open('e');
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
assert.equal(document.querySelectorAll('#mmx-super-pins,[data-mmx-super-id],[data-mmx-super-toggle],[data-mmx-super-source]').length, 0);
assert.equal(observers.live(), 0);
console.log('Super pins OK (24 host orders × 16 running sets, remount, reinjection, removal, recycling, disposal)');
