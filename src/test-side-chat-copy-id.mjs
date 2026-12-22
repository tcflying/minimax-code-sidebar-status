import assert from 'node:assert/strict';
import fs from 'node:fs';
import { StatusDb } from './lib/status-db.mjs';
import { buildRefreshExpression } from './lib/page-script.mjs';
import { attachFiber, makeDom } from './testlib/fake-dom.mjs';

const hiddenId = 'session_2708aa2b-4c3b-4985-b893-295147d0f2f1';
const secondHiddenId = 'session_6f4a4d5c-8f2b-4f0f-9b1e-42c1d8a7e6b3';
const db = Object.create(StatusDb.prototype);
db._sideChatOrigins = new Map([[hiddenId, 'mvs_f65c422f09214971895aa04366e35643']]);
const ids = db.sideChatSessionIds();
assert.deepEqual(ids, [hiddenId], 'getter exposes mapped hidden ID');
ids.push('session_mutated');
assert.deepEqual(db.sideChatSessionIds(), [hiddenId], 'getter returns a fresh array');

const expression = buildRefreshExpression({}, undefined, undefined, undefined, [hiddenId]);
assert.ok(expression.includes(`a.refresh({},undefined,undefined,undefined,["${hiddenId}"])`), 'refresh payload carries hidden ID as fifth arg');
assert.ok(!buildRefreshExpression({}).includes(hiddenId), 'old one-arg call stays unchanged');

const source = fs.readFileSync(new URL('./lib/page-script.mjs', import.meta.url), 'utf8');
assert.ok(source.includes('[data-testid^="sidechat-tab-"][role="tab"]'), 'targets SideChat tabs only');
assert.ok(source.includes('data-mmx-sidechat-copy-menu'), 'marks injected menu item');
assert.ok(source.includes("navigator.clipboard && typeof navigator.clipboard.writeText === 'function'"), 'click path uses system clipboard');
assert.ok(source.includes('writeText(state.sessionId)'), 'click copies resolved hidden session ID');
assert.ok(source.includes('[role="menu"]'), 'scans dynamically created host menu');
assert.ok(source.includes("if (menu.querySelector('[' + SIDECHAT_MENU_ATTR + ']')) return;"), 'does not insert duplicate item');
assert.ok(source.includes("removeEventListener('contextmenu', onSideChatContextMenu, true)"), 'dispose removes SideChat listener');
assert.ok(source.includes('sideChatMenuObserver.disconnect()'), 'dispose disconnects menu observer');

// Execute shipped SideChat resolver and menu path against project fake DOM.
const blockStart = source.indexOf('  var sideChatIds = new Set();');
const blockEnd = source.indexOf('  function apply() {', blockStart);
assert.ok(blockStart >= 0 && blockEnd > blockStart, 'SideChat block is sliceable');
const sideChatBlock = source.slice(blockStart, blockEnd);
const dom = makeDom();
const clipboardWrites = [];
const retryTimers = [];
const fakeWindow = {
  setTimeout: (fn, ms) => { retryTimers.push({ fn, ms, cancelled: false }); return retryTimers.length; },
  clearTimeout: (id) => { if (retryTimers[id - 1]) retryTimers[id - 1].cancelled = true; },
};
const fakeNavigator = { clipboard: { writeText: (value) => { clipboardWrites.push(value); } } };
const sideChat = new Function('document', 'navigator', 'window', 'MutationObserver', `var disposed = false;\nfunction fiberOf(node) { return node && node.__reactFiber$test || null; }\n${sideChatBlock}\nreturn { setSideChatSessionIds, sideChatSessionId, injectSideChatMenu, onSideChatContextMenu };`)(
  dom.document,
  fakeNavigator,
  fakeWindow,
  dom.observers.MutationObserver,
);
function runLatestRetry() {
  const timer = retryTimers[retryTimers.length - 1];
  assert.ok(timer && !timer.cancelled, 'expected an active menu retry');
  timer.cancelled = true;
  timer.fn();
}
const activityId = 'sidechat:0bb782b7-a8b6-4192-a0f5-4b91346f4e01';
const secondActivityId = 'sidechat:869c6e25-8f2b-4f0f-9b1e-42c1d8a7e6b3';
const tabHost = dom.el('div');
const tab = dom.el('div', {
  role: 'tab',
  'data-testid': `sidechat-tab-${activityId}`,
});
const secondTab = dom.el('div', {
  role: 'tab',
  'data-testid': `sidechat-tab-${secondActivityId}`,
});
tabHost.appendChild(tab);
tabHost.appendChild(secondTab);
const pane = dom.el('div', { 'data-testid': 'session-side-panel' });
pane.appendChild(dom.el('div', { 'data-part-id': `part-${hiddenId}-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa-text` }));
pane.appendChild(dom.el('div', { 'data-part-id': `part-${secondHiddenId}-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb-text` }));
dom.root.appendChild(tabHost);
dom.root.appendChild(pane);
attachFiber(tab, { memoizedState: { current: [activityId, hiddenId] } });
attachFiber(tabHost, { memoizedState: { current: [secondActivityId, secondHiddenId] } });
sideChat.setSideChatSessionIds([hiddenId, secondHiddenId]);
assert.equal(sideChat.sideChatSessionId(tab), hiddenId, 'first tab Fiber maps its own hidden session ID');
assert.equal(sideChat.sideChatSessionId(secondTab), secondHiddenId, 'second tab ancestor Fiber maps its own hidden session ID');
sideChat.setSideChatSessionIds([activityId, secondActivityId]);
assert.equal(sideChat.sideChatSessionId(tab), null, 'activity ID is rejected by UUID session whitelist');
assert.equal(sideChat.sideChatSessionId(secondTab), null, 'second activity ID is rejected by UUID session whitelist');

// Real host shape: tab Fiber return chain carries memoizedProps.chat mapping.
const propsActivityA = 'sidechat:11111111-1111-4111-8111-111111111111';
const propsActivityB = 'sidechat:22222222-2222-4222-8222-222222222222';
const propsActivityUnmapped = 'sidechat:33333333-3333-4333-8333-333333333333';
const unlistedId = 'session_44444444-4444-4444-8444-444444444444';
function propsChain(clientKey, serverId) {
  return {
    memoizedProps: {},
    return: {
      memoizedProps: { chat: { clientKey, serverId } },
      return: { memoizedProps: {}, return: null },
    },
  };
}
function propsTab(id, testId) {
  const el = dom.el('div', { role: 'tab', 'data-testid': `sidechat-tab-${testId}` });
  dom.root.appendChild(el);
  return el;
}
const propsTabA = propsTab('a', propsActivityA);
const propsTabB = propsTab('b', propsActivityB);
const noMapTab = propsTab('none', propsActivityUnmapped);
const mismatchKeyTab = propsTab('mismatch', propsActivityA);
const unlistedTab = propsTab('unlisted', propsActivityA);
attachFiber(propsTabA, propsChain(propsActivityA, hiddenId));
attachFiber(propsTabB, propsChain(propsActivityB, secondHiddenId));
attachFiber(mismatchKeyTab, propsChain(propsActivityB, hiddenId));
attachFiber(unlistedTab, propsChain(propsActivityA, unlistedId));
sideChat.setSideChatSessionIds([hiddenId, secondHiddenId]);
assert.equal(sideChat.sideChatSessionId(propsTabA), hiddenId, 'props.chat maps first tab independently');
assert.equal(sideChat.sideChatSessionId(propsTabB), secondHiddenId, 'props.chat maps second tab independently');
assert.equal(sideChat.sideChatSessionId(noMapTab), null, 'unmapped tab does not borrow another tab mapping');
assert.equal(sideChat.sideChatSessionId(mismatchKeyTab), null, 'props.chat clientKey must match activityId');
assert.equal(sideChat.sideChatSessionId(unlistedTab), null, 'props.chat serverId must be whitelisted');
sideChat.setSideChatSessionIds([hiddenId]);
const unrelatedMenu = dom.el('ul', { role: 'menu' }, [dom.el('li', { role: 'menuitem' }, ['无关'])]);
const priorMenuHost = dom.el('div', { class: 'sidechat-context-menu' });
const priorMenu = dom.el('ul', { role: 'menu', class: 'ant-dropdown-menu old-menu' }, [dom.el('li', { role: 'menuitem' }, ['旧菜单'])]);
priorMenuHost.appendChild(priorMenu);
dom.root.appendChild(priorMenuHost);
function sideChatHostMenu(className, labelText) {
  const icon = dom.el('div', { class: 'size-4 shrink-0' });
  const text = dom.el('div', { class: 'desktop-text-ui-body flex min-w-0 flex-1 items-center host-real-text-layer' }, [labelText]);
  const row = dom.el('div', { class: 'relative flex w-full min-w-0 items-center' }, [icon, text]);
  const inner = dom.el('div', { class: 'matrix-menu-item desktop-text-ui-body px-2 py-1 flex items-center text-text_default_primary' }, [row]);
  const title = dom.el('span', { class: 'ant-dropdown-menu-title-content' }, [inner]);
  return dom.el('ul', { role: 'menu', class: className }, [dom.el('li', { role: 'menuitem', class: 'ant-dropdown-menu-item' }, [title])]);
}
const menuHost = dom.el('div', { class: 'sidechat-context-menu' });
const menu = sideChatHostMenu('ant-dropdown-menu mavis-dropdown-scope-r8e4', '关闭当前');
menuHost.appendChild(menu);
sideChat.onSideChatContextMenu({ isTrusted: true, target: tab });
assert.equal(dom.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'host menu mounts after contextmenu');
dom.root.appendChild(menuHost);
dom.root.appendChild(unrelatedMenu);
sideChat.injectSideChatMenu();
assert.equal(dom.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'trusted SideChat contextmenu injects one item');
assert.equal(priorMenu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'prior nested SideChat menu is excluded');
assert.equal(menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'new nested SideChat menu is selected');
assert.equal(unrelatedMenu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'ordinary role=menu is isolated');
sideChat.injectSideChatMenu();
assert.equal(dom.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'repeat injection does not duplicate item');
const copyItem = dom.querySelector('[data-mmx-sidechat-copy-menu]');
const copyTitle = copyItem.firstElementChild;
const copyInner = copyTitle && copyTitle.firstElementChild;
const copyLabel = copyInner && copyInner.firstElementChild;
assert.ok(copyTitle && copyTitle.className.split(/\s+/).includes('ant-dropdown-menu-title-content'), 'copy item keeps host title wrapper');
assert.ok(copyInner && copyInner.className.split(/\s+/).includes('matrix-menu-item'), 'copy item mirrors host matrix-menu-item container');
assert.ok(copyInner && copyInner.className.split(/\s+/).includes('text-text_default_primary'), 'copy item inherits host color class');
assert.ok(copyInner && copyInner.className.split(/\s+/).includes('desktop-text-ui-body'), 'outer host layer keeps its own desktop text class');
assert.ok(copyLabel && copyLabel.className.split(/\s+/).includes('host-real-text-layer'), 'copy label uses inner actual text layer');
assert.ok(copyLabel && copyLabel.className.split(/\s+/).includes('desktop-text-ui-body'), 'copy item inherits inner text class');
assert.ok(copyLabel && !copyLabel.className.split(/\s+/).includes('matrix-menu-item'), 'copy label does not duplicate outer matrix wrapper');
assert.equal(copyLabel && copyLabel.textContent, '复制会话 ID', 'injected label keeps copy-session text');
assert.equal(copyItem.children[1].textContent, 'Ctrl+Alt+C', 'shortcut keeps Ctrl+Alt+C text');
copyItem.dispatch('click', { isTrusted: false });
assert.deepEqual(clipboardWrites, [], 'untrusted click never touches clipboard');
copyItem.dispatch('click', { isTrusted: true });
assert.deepEqual(clipboardWrites, [hiddenId], 'trusted menu click writes hidden session ID');

// Real AntD portal hides and reuses the same host menu node.
menuHost.className = 'sidechat-context-menu ant-dropdown-hidden';
sideChat.onSideChatContextMenu({ isTrusted: true, target: propsTabA });
menuHost.className = 'sidechat-context-menu';
runLatestRetry();
assert.equal(menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'same host menu reopens and injects A item');
assert.equal(dom.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'reopen keeps one copy item');

// If the reused node is still visible at capture time, retry must bind it instead of excluding it forever.
clipboardWrites.length = 0;
sideChat.onSideChatContextMenu({ isTrusted: true, target: propsTabA });
runLatestRetry();
assert.equal(menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'A->A reuse binds same visible menu node');
dom.querySelector('[data-mmx-sidechat-copy-menu]').dispatch('click', { isTrusted: true });
assert.deepEqual(clipboardWrites, [hiddenId], 'A->A reused node copies A session ID');

// Reuse across tabs must rebind to the latest tab, never leak the previous ID.
sideChat.setSideChatSessionIds([hiddenId, secondHiddenId]);
clipboardWrites.length = 0;
sideChat.onSideChatContextMenu({ isTrusted: true, target: propsTabB });
assert.equal(menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'B contextmenu removes old A item');
runLatestRetry();
assert.equal(menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'A->B reuses same host menu node');
dom.querySelector('[data-mmx-sidechat-copy-menu]').dispatch('click', { isTrusted: true });
assert.deepEqual(clipboardWrites, [secondHiddenId], 'A->B reused node copies B session ID');
sideChat.onSideChatContextMenu({ isTrusted: true, target: propsTabA });
runLatestRetry();
assert.equal(menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'A->B->A restores item on same node');
dom.querySelector('[data-mmx-sidechat-copy-menu]').dispatch('click', { isTrusted: true });
assert.deepEqual(clipboardWrites, [secondHiddenId, hiddenId], 'A->B->A copies A session ID again');

// A separate B menu takes precedence; the still-open A menu must stay untouched.
clipboardWrites.length = 0;
sideChat.onSideChatContextMenu({ isTrusted: true, target: propsTabB });
const separateB = sideChatHostMenu('sidechat-context-menu', '关闭当前');
dom.root.appendChild(separateB);
sideChat.injectSideChatMenu();
assert.equal(menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'A->B does not pollute old A menu');
assert.equal(separateB.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'new B menu gets one item');
separateB.querySelector('[data-mmx-sidechat-copy-menu]').dispatch('click', { isTrusted: true });
assert.deepEqual(clipboardWrites, [secondHiddenId], 'separate B menu copies B session ID');
separateB.remove();
sideChat.setSideChatSessionIds([hiddenId]);

// Contextmenu without a valid mapping must clear a stale injected item.
sideChat.onSideChatContextMenu({ isTrusted: true, target: noMapTab });
assert.equal(dom.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'unmapped contextmenu cleans previous item');

// Host may create its portal menu after contextmenu returns: short retry catches it once.
menu.remove();
sideChat.onSideChatContextMenu({ isTrusted: true, target: propsTabA });
assert.equal(dom.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'no menu yet: no synchronous injection');
const lateMenu = sideChatHostMenu('sidechat-context-menu', '关闭当前');
dom.root.appendChild(lateMenu);
const pendingRetries = retryTimers.filter((t) => t && !t.cancelled);
assert.equal(pendingRetries.length, 1, 'contextmenu schedules one short retry');
pendingRetries[0].fn();
assert.equal(dom.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'short retry injects into late menu');
sideChat.injectSideChatMenu();
assert.equal(dom.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'retry injection does not duplicate item');
assert.equal(unrelatedMenu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'unrelated role=menu is never injected');

// Bound menu closes: fail closed, never spill old state into a new menu.
const retryBefore = retryTimers.length;
lateMenu.remove();
sideChat.onSideChatContextMenu({ isTrusted: true, target: propsTabA });
const boundMenu = sideChatHostMenu('sidechat-context-menu', '当前');
dom.root.appendChild(boundMenu);
sideChat.injectSideChatMenu();
assert.equal(boundMenu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'contextmenu binds menu A and injects');
assert.equal(retryTimers.length, retryBefore + 1, 'contextmenu queues one retry for bound menu');
const menuB = sideChatHostMenu('sidechat-context-menu', '设置');
dom.root.appendChild(menuB);
boundMenu.remove();
sideChat.injectSideChatMenu();
assert.equal(menuB.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'closed bound menu does not inject into menu B');
assert.equal(dom.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'closed bound menu clears marker');
assert.equal(retryTimers[retryTimers.length - 1].cancelled, true, 'fail closed clears pending retry');
sideChat.injectSideChatMenu();
assert.equal(menuB.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'state cleared after bound menu closes');

// No menu through 80ms must clear state before an unrelated role=menu appears.
menuB.remove();
sideChat.onSideChatContextMenu({ isTrusted: true, target: propsTabA });
retryTimers[retryTimers.length - 1].fn();
const unrelatedAfterRetry = dom.el('ul', { role: 'menu' }, [dom.el('li', { role: 'menuitem' }, ['无关'])]);
dom.root.appendChild(unrelatedAfterRetry);
sideChat.injectSideChatMenu();
assert.equal(unrelatedAfterRetry.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'retry timeout clears stale state before unrelated menu');
console.log('PASS side-chat-copy-id assertions');
