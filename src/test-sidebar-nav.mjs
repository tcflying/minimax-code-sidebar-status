import assert from 'node:assert/strict';
import { buildBootstrapExpression, GLOBAL } from './lib/page-script.mjs';
import { makeDom } from './testlib/fake-dom.mjs';

const { document, root, el, observers } = makeDom();
const frames = [];
const storage = new Map();
const windowEvents = el('div');
const window = {
  MutationObserver: observers.MutationObserver,
  localStorage: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: key => storage.delete(key),
  },
  requestAnimationFrame: fn => frames.push(fn), cancelAnimationFrame() {},
  setTimeout() {}, clearTimeout() {}, setInterval() {}, clearInterval() {},
  addEventListener: windowEvents.addEventListener.bind(windowEvents),
  removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
};
const globals = { window, document, ...window,
  getComputedStyle: () => ({ position: 'relative' }), CSS: { escape: String } };
const bootstrap = new Function(...Object.keys(globals), 'return ' + buildBootstrapExpression({ status: {} }));

function settle() {
  for (let i = 0; i < 12; i++) {
    observers.flush();
    if (!frames.length && !observers.pending()) return;
    for (const frame of frames.splice(0)) frame();
  }
  assert.fail('sidebar did not settle');
}

const labels = ['轻应用', '插件 · 技能', '定时', '资料空间', '网站', '远程'];
const item = (label, extra = [], attrs = {}) => el('button', {
  type: 'button', class: 'mavis-sidebar-item', ...attrs,
}, [el('span', {}, label), ...extra]);
const local = item('本地');
const cloud = item('云端');
const session = item('网站', [], { 'data-shortcut-session-target': 'mvs_sidebar_nav_fixture' });
const sessionList = el('ul', {}, el('li', {}, session));
const sidebar = el('aside', { class: 'mavis-sidebar' }, el('section', {}, [local, cloud, sessionList]));
root.appendChild(sidebar);

function mountNav(plain = false, countText = '3') {
  const newTask = item('新建任务');
  const beta = el('span', {}, 'Beta');
  const count = el('span', {}, countText);
  const bunny = item('Bunny', [beta, count]);
  const targets = labels.map(label => item(label));
  const buttons = [newTask, bunny, ...targets];
  if (plain) for (const button of buttons) button.removeAttribute('class');
  const navRows = buttons.map((button, i) => plain && i === 0 ? button : el('div', {}, button));
  const nav = el(plain ? 'div' : 'nav', {}, navRows);
  sidebar.insertBefore(nav, sidebar.firstElementChild);
  return { nav, navRows, newTask, bunny, beta, count, targets };
}

const hidden = '[data-mmx-nav-hidden]';
const toggleSelector = '[data-mmx-nav-toggle]';

function checkNav({ nav, navRows, targets, newTask, bunny }, expanded) {
  const toggles = document.querySelectorAll(toggleSelector);
  assert.equal(toggles.length, 1, 'one navigation toggle');
  const [toggle] = toggles;
  assert.ok(toggle.matches('button'), 'the toggle is a native button');
  assert.ok(toggle.getAttribute('aria-label')?.trim(), 'the toggle has an explicit accessible label');
  assert.equal(toggle.getAttribute('aria-expanded'), String(expanded));
  const marked = document.querySelectorAll(hidden);
  assert.equal(marked.length, expanded ? 0 : labels.length, 'one hide marker per collapsed entry');
  for (const [i, target] of targets.entries()) {
    assert.ok(nav.contains(target), labels[i] + ' stays in the navigation');
    const marker = target.closest(hidden);
    if (expanded) assert.equal(marker, null, labels[i] + ' is visible');
    else assert.ok(marker === target || marker === navRows[i + 2],
      labels[i] + ' is hidden at the button or its own row');
  }
  for (const kept of [newTask, bunny, local, cloud, sessionList, session, toggle]) {
    assert.ok(kept.isConnected, kept.textContent + ' stays in the DOM');
    assert.equal(kept.closest(hidden), null, kept.textContent + ' stays visible');
  }
  return toggle;
}

function click(toggle) {
  const event = document.dispatch('click', { target: toggle, isTrusted: true });
  if (!event.cancelBubble) toggle.dispatch('click', event);
  settle();
}

function start() {
  assert.equal(bootstrap(...Object.values(globals)).ok, true);
  settle();
}

function refresh() {
  window[GLOBAL].refresh({});
  settle();
}

function dispose() {
  window[GLOBAL].dispose();
  settle();
  assert.equal(document.querySelectorAll(hidden).length, 0, 'dispose clears every hide marker');
  assert.equal(document.querySelectorAll(toggleSelector).length, 0, 'dispose removes the toggle');
}

const nested = mountNav();
start();
checkNav(nested, false);
const css = document.querySelectorAll('style').map(style => style.textContent).join('\n');
assert.match(css, /(?:^|})\s*\[data-mmx-nav-hidden\]\s*\{(?:[^{}]*;)?\s*display\s*:\s*none\s*(?:!\s*important\s*)?[;}]/,
  'the hide marker removes the row from layout');

let badge = nested.count;
for (const value of ['12', '99+', null]) {
  badge.remove();
  if (value !== null) {
    badge = el('span', {}, value);
    nested.bunny.appendChild(badge);
  }
  settle();
  checkNav(nested, false);
  refresh();
  checkNav(nested, false);
  start();
  checkNav(nested, false);
}
nested.beta.remove();
refresh();
checkNav(nested, false);
start();
click(checkNav(nested, false));
checkNav(nested, true);
for (let i = 0; i < 3; i++) {
  refresh();
  checkNav(nested, true);
}
start();
checkNav(nested, false);

dispose();
for (const entry of [nested.newTask, nested.bunny, ...nested.targets, local, cloud, sessionList, session]) {
  assert.ok(entry.isConnected, 'dispose preserves ' + entry.textContent);
}
nested.nav.remove();

const plain = mountNav(true, '12');
start();
click(checkNav(plain, false));
click(checkNav(plain, true));
checkNav(plain, false);
for (const entry of [plain.newTask, plain.bunny]) {
  let clicks = 0;
  entry.addEventListener('click', () => clicks++);
  click(entry);
  assert.equal(clicks, 1, entry.textContent + ' remains clickable');
  checkNav(plain, false);
}
plain.nav.insertBefore(plain.bunny, plain.navRows[1]);
refresh();
assert.equal(document.querySelectorAll(toggleSelector).length, 0, 'the navigation group cannot host the toggle');
assert.equal(document.querySelectorAll(hidden).length, 0, 'entries stay visible without a toggle');
dispose();
plain.nav.remove();

// The same button labels in a generic group do not establish a navigation.
const ambiguous = el('div', {}, labels.map(label => el('div', {}, item(label))));
const splitNav = [
  el('div', {}, [item('新建任务'), item('Bunny')]),
  el('div', {}, [item('新建任务'), ...labels.map(label => item(label))]),
];
const afterNav = sidebar.firstElementChild;
for (const groups of [[ambiguous], splitNav]) {
  for (const group of groups) sidebar.insertBefore(group, afterNav);
  for (const apply of [start, refresh]) {
    apply();
    assert.equal(document.querySelectorAll(hidden).length, 0, 'incomplete groups must not hide anything');
    assert.equal(document.querySelectorAll(toggleSelector).length, 0, 'incomplete groups must not have a toggle');
  }
  dispose();
  for (const group of groups) group.remove();
}

const realNewTask = el('button', { type: 'button' }, [el('span', {}, '新建任务'), el('span', {}, 'Ctrl+N')]);
const realBunny = el('button', { type: 'button' }, [el('span', {}, 'Bunny'), el('span', {}, 'Beta')]);
const realCount = el('span', { role: 'img' }, '3');
const realRow = children => el('div', { class: 'mavis-sidebar-item' }, children);
const newTaskRow = realRow(realNewTask);
const bunnyRow = realRow([realBunny, realCount]);
const fixed = el('div', { 'data-testid': 'electron-fixed-navigation' }, [newTaskRow, bunnyRow]);
const realTargets = ['轻应用', '插件・技能', '定时', '资料空间', '网站', '远程']
  .map(label => el('button', { type: 'button' }, label));
const realRows = realTargets.map(realRow);
const realSidebar = el('div', { 'data-testid': 'sidebar-content' }, [el('div', {}, fixed), el('div', {}, realRows)]);
const sidebarCard = el('div', { 'data-testid': 'sidebar-base-card' }, realSidebar);
root.appendChild(sidebarCard);
const realNav = { nav: realSidebar, navRows: [newTaskRow, bunnyRow, ...realRows], targets: realTargets,
  newTask: realNewTask, bunny: realBunny };

start();
const realToggle = checkNav(realNav, false);
assert.deepEqual([...document.querySelectorAll(hidden)], realRows, 'only the six entry rows are hidden');
assert.equal(realToggle.parentElement, bunnyRow);
assert.deepEqual([...bunnyRow.children], [realBunny, realCount, realToggle], 'the toggle follows the badge');
click(realToggle);
checkNav(realNav, true);
refresh();
assert.equal(checkNav(realNav, true), realToggle);
click(realToggle);
checkNav(realNav, false);
assert.deepEqual([...document.querySelectorAll(hidden)], realRows, 'collapsing hides the six rows again');
dispose();
assert.equal(bunnyRow.hasAttribute('data-mmx-nav-anchor'), false, 'dispose clears the Bunny row marker');
sidebarCard.remove();

const ordinaryEntries = ['新建任务', 'Bunny', ...labels].map(label => item(label));
const ordinaryGroup = el('div', {}, ordinaryEntries.map(entry => el('div', {}, entry)));
document.body.appendChild(ordinaryGroup);
start();
assert.equal(document.querySelectorAll(hidden).length, 0, 'a group outside navigation must not hide any entries');
assert.equal(document.querySelectorAll(toggleSelector).length, 0, 'a group outside navigation must not have a toggle');
for (const entry of ordinaryEntries) {
  assert.ok(entry.isConnected, entry.textContent + ' stays in the DOM');
  assert.equal(entry.closest(hidden), null, entry.textContent + ' stays visible');
}
dispose();
ordinaryGroup.remove();

console.log('OK sidebar navigation lifecycle and isolation');
