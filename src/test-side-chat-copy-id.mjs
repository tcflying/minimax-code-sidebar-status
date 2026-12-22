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
assert.ok(source.includes("attributeFilter: ['class', 'style', 'hidden', 'aria-hidden']"), 'menu observer watches portal class changes');
assert.ok(source.includes("if (typeof removeSideChatMenuItems === 'function') removeSideChatMenuItems();"), 'dispose removes portal popup through shared cleanup');
assert.ok(source.includes("if (typeof clearSideChatMenuCloseListeners === 'function') clearSideChatMenuCloseListeners();"), 'dispose clears SideChat close listeners');
assert.ok(source.includes("popup.style.position = 'fixed'"), 'portal popup uses fixed positioning');
assert.ok(source.includes('li.getBoundingClientRect()'), 'portal popup positioned from parent rect');
assert.ok(source.includes('document.body || document.documentElement'), 'portal popup mounts on document body');

// Execute shipped SideChat resolver and menu path against project fake DOM.
const blockStart = source.indexOf('  var sideChatIds = new Set();');
const blockEnd = source.indexOf('  function apply() {', blockStart);
assert.ok(blockStart >= 0 && blockEnd > blockStart, 'SideChat block is sliceable');
const sideChatBlock = source.slice(blockStart, blockEnd);
const dom = makeDom();
const clipboardWrites = [];
const retryTimers = [];
function fakeGetComputedStyle(node) {
  const style = (node && node.style) || {};
  let pointerEvents = style.pointerEvents;
  if (!pointerEvents && node && node.parentElement) pointerEvents = fakeGetComputedStyle(node.parentElement).pointerEvents;
  return {
    display: style.display || 'block',
    visibility: style.visibility || 'visible',
    pointerEvents: pointerEvents || 'auto',
  };
}
const fakeWindow = {
  getComputedStyle: fakeGetComputedStyle,
  setTimeout: (fn, ms) => { retryTimers.push({ fn, ms, cancelled: false }); return retryTimers.length; },
  clearTimeout: (id) => { if (retryTimers[id - 1]) retryTimers[id - 1].cancelled = true; },
};
const fakeNavigator = { clipboard: { writeText: (value) => { clipboardWrites.push(value); } } };
const sideChat = new Function('document', 'navigator', 'window', 'MutationObserver', `var disposed = false;\nfunction fiberOf(node) { return node && node.__reactFiber$test || null; }\n${sideChatBlock}\nreturn { setSideChatSessionIds, sideChatSessionId, injectSideChatMenu, onSideChatContextMenu, removeSideChatMenuItems };`)(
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
  const wrap = dom.el('div', { class: 'ant-dropdown-trigger' });
  const el = dom.el('div', { role: 'tab', 'data-testid': `sidechat-tab-${testId}` });
  wrap.appendChild(el);
  dom.root.appendChild(wrap);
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
// --- Linked Fiber hosts: fail closed, UI behavior, cleanup, state-start close listeners ---
const tabARef = { current: { nativeElement: propsTabA.parentElement, popupElement: null } };
const tabBRef = { current: { nativeElement: propsTabB.parentElement, popupElement: null } };
function attachLinkedTrigger(tabEl, ref, activityKey, sessionId) {
  attachFiber(tabEl, {
    memoizedProps: {},
    return: {
      memoizedProps: { chat: { clientKey: activityKey, serverId: sessionId } },
      return: {
        memoizedProps: { prefixCls: 'ant-dropdown', popupClassName: 'mavis-dropdown sidechat-context-menu' },
        ref,
        return: null,
      },
    },
  });
}
attachLinkedTrigger(propsTabA, tabARef, propsActivityA, hiddenId);
attachLinkedTrigger(propsTabB, tabBRef, propsActivityB, secondHiddenId);
function sideChatHostMenu(className, labelText) {
  const icon = dom.el('div', { class: 'size-4 shrink-0' });
  const text = dom.el('div', { class: 'desktop-text-ui-body flex min-w-0 flex-1 items-center host-real-text-layer' }, [labelText]);
  const row = dom.el('div', { class: 'relative flex w-full min-w-0 items-center' }, [icon, text]);
  const inner = dom.el('div', { class: 'matrix-menu-item desktop-text-ui-body px-2 py-1 flex items-center text-text_default_primary' }, [row]);
  const title = dom.el('span', { class: 'ant-dropdown-menu-title-content' }, [inner]);
  return dom.el('ul', { role: 'menu', class: className }, [dom.el('li', { role: 'menuitem', class: 'ant-dropdown-menu-item' }, [title])]);
}
function activeRetryFrom(start) {
  for (let i = retryTimers.length - 1; i >= start; i--) {
    if (!retryTimers[i].cancelled) return retryTimers[i];
  }
  return null;
}
function stepRetryFrom(start) {
  const timer = activeRetryFrom(start);
  assert.ok(timer, 'expected active retry timer');
  timer.cancelled = true;
  timer.fn();
}
function drainRetries(start) {
  let ticks = 0;
  while (activeRetryFrom(start) && ticks < 100) {
    stepRetryFrom(start);
    ticks += 1;
  }
  assert.ok(ticks < 100, 'retry budget is bounded');
}
function visibleHost(ref, menuClass, label) {
  const host = dom.el('div', { class: 'sidechat-context-menu ant-dropdown ant-slide-up-enter' });
  const menu = sideChatHostMenu(menuClass || 'ant-dropdown-menu', label || '关闭当前');
  host.appendChild(menu);
  ref.current.popupElement = host;
  return { host, menu };
}
const ownedPopupSelector = '[data-mmx-sidechat-copy-popup="1"]';

sideChat.setSideChatSessionIds([hiddenId, secondHiddenId]);
const unrelatedMenu = dom.el('ul', { role: 'menu' }, [dom.el('li', { role: 'menuitem' }, ['无关'])]);
dom.root.appendChild(unrelatedMenu);
const menuHost = dom.el('div', { class: 'sidechat-context-menu' });
const menu = sideChatHostMenu('ant-dropdown-menu mavis-dropdown-scope-r8e4', '关闭当前');
menuHost.appendChild(menu);
tabARef.current.popupElement = menuHost;
sideChat.onSideChatContextMenu({ isTrusted: true, target: propsTabA });
assert.equal(dom.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'linked host menu mounts after contextmenu');
assert.equal(dom.document.docListenerCount('mousedown'), 1, 'pending state registers mousedown close listener');
assert.equal(dom.document.docListenerCount('keydown'), 1, 'pending state registers keydown close listener');
dom.root.appendChild(menuHost);
sideChat.injectSideChatMenu();
assert.equal(dom.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'trusted SideChat contextmenu injects one linked item');
assert.equal(menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'linked host menu is selected');
assert.equal(unrelatedMenu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'ordinary role=menu is isolated');
sideChat.injectSideChatMenu();
assert.equal(dom.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'repeat injection does not duplicate item');
assert.equal(dom.document.docListenerCount('mousedown'), 1, 'successful injection does not duplicate mousedown listener');
assert.equal(dom.document.docListenerCount('keydown'), 1, 'successful injection does not duplicate keydown listener');
let copySubmenu = dom.querySelector('[data-mmx-sidechat-copy-menu]');
assert.equal(copySubmenu.tagName, 'LI', 'submenu root is li');
assert.equal(copySubmenu.getAttribute('role'), 'menuitem', 'submenu root is menuitem');
assert.ok(copySubmenu.className.split(/\s+/).includes('ant-dropdown-menu-submenu'), 'submenu root keeps host submenu class');
const copySubTitle = copySubmenu.firstElementChild;
const copyArrow = copySubTitle && copySubTitle.querySelector('.ant-dropdown-menu-submenu-arrow');
const copySubTitleStyle = (copySubTitle && copySubTitle.style) || {};
assert.equal(copySubTitleStyle.display, 'flex', 'submenu title is flex row');
assert.equal(copySubTitleStyle.alignItems, 'center', 'submenu title centers items');
assert.equal(copySubTitleStyle.justifyContent, 'space-between', 'submenu title keeps label left, arrow right');
assert.equal(copySubTitleStyle.width, '100%', 'submenu title spans full row');
assert.equal(copySubTitleStyle.boxSizing, 'border-box', 'submenu title box sizing stays border-box');
assert.ok(copyArrow && copyArrow.style.flex === '0 0 auto' && copyArrow.style.marginLeft, 'submenu arrow keeps inline flex sizing and left gap');
const submenuInner = copySubmenu.firstElementChild && copySubmenu.firstElementChild.querySelector('.matrix-menu-item');
assert.equal(submenuInner && submenuInner.textContent, '复制', 'submenu parent label is 复制');
let copyItem = dom.querySelector('.mavis-sidebar-copy-popup ul[role="menu"] li[role="menuitem"]');
assert.ok(copyItem && copyItem.parentElement.classList.contains('ant-dropdown-menu'), 'copy item lives in submenu ul');
assert.equal(copyItem.closest('li[role="menuitem"]'), copyItem, 'copy item is nested under its own li, not sibling of submenu');
assert.equal(copyItem.getAttribute('role'), 'menuitem', 'copy item has menuitem role');
assert.equal(copyItem.getAttribute('tabindex'), '0', 'copy item is keyboard focusable');
assert.equal(copyItem.textContent, '复制会话 ID', 'child item label is 复制会话 ID');
assert.ok(!copySubmenu.textContent.includes('Ctrl+Alt+C'), 'shortcut text removed');
const copyTitle = copyItem.firstElementChild;
const copyInner = copyTitle && copyTitle.firstElementChild;
const copyLabel = copyInner && copyInner.firstElementChild;
assert.ok(copyTitle && copyTitle.className.split(/\s+/).includes('ant-dropdown-menu-title-content'), 'copy item keeps host title wrapper');
assert.ok(copyInner && copyInner.className.split(/\s+/).includes('matrix-menu-item'), 'copy item mirrors host matrix wrapper');
assert.ok(copyInner && copyInner.className.split(/\s+/).includes('text-text_default_primary'), 'copy item inherits host color class');
assert.ok(copyInner && copyInner.className.split(/\s+/).includes('desktop-text-ui-body'), 'outer host layer keeps its own desktop text class');
assert.ok(copyLabel && copyLabel.className.split(/\s+/).includes('host-real-text-layer'), 'copy label uses inner actual text layer');
assert.ok(copyLabel && copyLabel.className.split(/\s+/).includes('desktop-text-ui-body'), 'copy item inherits inner text class');
assert.ok(copyLabel && !copyLabel.className.split(/\s+/).includes('matrix-menu-item'), 'copy label does not duplicate outer matrix wrapper');
assert.equal(copyLabel && copyLabel.textContent, '复制会话 ID', 'injected label keeps copy-session text');
let copyPopup = dom.querySelector('.mavis-sidebar-copy-popup');
const submenuArrow = copySubmenu.querySelector('.ant-dropdown-menu-submenu-arrow');
assert.ok(submenuArrow && submenuArrow.textContent === '›', 'submenu parent shows right arrow');
assert.equal(copySubmenu.getAttribute('aria-haspopup'), 'true', 'submenu parent declares popup');
assert.equal(copySubmenu.getAttribute('aria-expanded'), 'false', 'submenu collapsed by default');
assert.equal(copySubmenu.querySelector('.mavis-sidebar-copy-popup'), null, 'popup is not nested inside host menu li');
assert.equal(copyPopup.parentElement, dom.document.body, 'submenu popup portals to document.body');
assert.ok(copyPopup.contains(copyItem), 'portal popup contains nested copy item');
assert.equal(copyPopup.style.position, 'fixed', 'portal popup fixed position escapes host overflow');
assert.equal(copyPopup.style.display, 'none', 'submenu popup hidden by default');
assert.equal(copyPopup.style.backgroundColor, '#fff', 'submenu popup has opaque white background');
assert.equal(copyPopup.style.borderRadius, '12px', 'submenu popup matches host radius');
assert.equal(copyPopup.style.boxShadow, 'rgba(10, 10, 10, 0.09) 0px 0px 0px 0.5px inset, rgba(10, 10, 10, 0.09) 0px 0px 20px 0px', 'submenu popup matches host shadow');
assert.equal(copyPopup.style.overflow, 'hidden', 'submenu popup clips children to radius');
assert.equal(copyPopup.querySelector('ul[role="menu"]').style.backgroundColor, '#fff', 'submenu list has white background');
copySubmenu.getBoundingClientRect = () => ({ left: 100, top: 80, right: 300, bottom: 112, width: 200, height: 32 });
copyPopup.getBoundingClientRect = () => ({ left: 0, top: 0, right: 160, bottom: 40, width: 160, height: 40 });
fakeWindow.innerWidth = 1024;
fakeWindow.innerHeight = 768;
copySubmenu.dispatch('mouseenter');
assert.equal(copyPopup.style.display, 'block', 'hover parent shows submenu');
assert.equal(copySubmenu.getAttribute('aria-expanded'), 'true', 'hover marks parent expanded');
assert.equal(copyPopup.style.left, '302px', 'portal popup opens beside parent right edge');
assert.equal(copyPopup.style.top, '80px', 'portal popup aligns with parent top');
assert.equal(copySubmenu.listenerCount('click'), 0, 'parent never binds click that could block host close');
copySubmenu.dispatch('mouseleave');
assert.equal(copyPopup.style.display, 'block', 'parent leave keeps portal popup open during bridge delay');
const bridgeTimer = retryTimers[retryTimers.length - 1];
assert.ok(bridgeTimer && !bridgeTimer.cancelled, 'parent leave schedules delayed hide');
copyPopup.dispatch('mouseenter');
assert.equal(bridgeTimer.cancelled, true, 'entering popup cancels pending hide');
copyPopup.dispatch('mouseleave');
const popupLeaveTimer = retryTimers[retryTimers.length - 1];
assert.ok(popupLeaveTimer && !popupLeaveTimer.cancelled, 'popup leave schedules delayed hide');
copySubmenu.dispatch('mouseenter');
assert.equal(popupLeaveTimer.cancelled, true, 're-entering parent cancels popup hide');
copySubmenu.dispatch('mouseleave');
const collapseTimer = retryTimers[retryTimers.length - 1];
assert.ok(collapseTimer && !collapseTimer.cancelled, 'leaving both sides schedules hide');
collapseTimer.cancelled = true;
collapseTimer.fn();
assert.equal(copyPopup.style.display, 'none', 'delayed hide closes popup after leaving both sides');
assert.equal(copySubmenu.getAttribute('aria-expanded'), 'false', 'delayed hide marks parent collapsed');
copySubmenu.dispatch('focusin');
assert.equal(copyPopup.style.display, 'block', 'keyboard focus parent shows submenu');
copySubmenu.dispatch('focusout', { relatedTarget: copyItem });
assert.equal(copyPopup.style.display, 'block', 'focus moving into portal child keeps submenu open');
copyItem.dispatch('focusout', { relatedTarget: null });
const focusTimer = retryTimers[retryTimers.length - 1];
assert.ok(focusTimer && !focusTimer.cancelled, 'focus leaving both sides schedules hide');
focusTimer.cancelled = true;
focusTimer.fn();
assert.equal(copyPopup.style.display, 'none', 'focus leaving parent and portal hides submenu');
copySubmenu.dispatch('mouseenter');
copyItem.dispatch('click', { isTrusted: false });
assert.deepEqual(clipboardWrites, [], 'untrusted click never touches clipboard');
assert.equal(copyPopup.style.display, 'block', 'untrusted click leaves popup open');
copyItem.dispatch('click', { isTrusted: true });
assert.deepEqual(clipboardWrites, [hiddenId], 'trusted menu click writes hidden session ID');
assert.equal(copyPopup.isConnected, false, 'trusted copy click removes portal popup');
assert.equal(dom.querySelectorAll(ownedPopupSelector).length, 0, 'trusted copy click leaves no owned popup');
assert.equal(dom.document.docListenerCount('mousedown'), 0, 'trusted copy click clears mousedown listener');
assert.equal(dom.document.docListenerCount('keydown'), 0, 'trusted copy click clears keydown listener');
assert.equal(dom.document.docListenerCount('pointermove'), 0, 'trusted copy click clears pointermove bridge');
function reopenSideChatPopup() {
  sideChat.onSideChatContextMenu({ isTrusted: true, target: propsTabA });
  sideChat.injectSideChatMenu();
  copySubmenu = dom.querySelector('[data-mmx-sidechat-copy-menu]');
  copyPopup = dom.querySelector('.mavis-sidebar-copy-popup');
  copyItem = copyPopup.querySelector('li[role="menuitem"]');
  copySubmenu.getBoundingClientRect = () => ({ left: 100, top: 80, right: 300, bottom: 112, width: 200, height: 32 });
  copyPopup.getBoundingClientRect = () => ({ left: 0, top: 0, right: 160, bottom: 40, width: 160, height: 40 });
  copySubmenu.dispatch('mouseenter');
}
reopenSideChatPopup();

// Regression: CDP pointer enters portal popup across the 160ms bridge.
copySubmenu.dispatch('mouseenter');
copySubmenu.dispatch('mouseleave');
const slowBridge = retryTimers[retryTimers.length - 1];
assert.ok(slowBridge && !slowBridge.cancelled, 'parent leave arms hide before pointer reaches portal');
const writesBeforeSlowClick = clipboardWrites.length;
dom.document.dispatch('pointermove', { clientX: 50, clientY: 20, target: copyItem });
assert.equal(slowBridge.cancelled, true, 'pointermove into portal popup cancels parent-leave hide');
assert.equal(dom.document.docListenerCount('pointermove'), 1, 'document pointermove bridge registered once');
const beforeInsideLeave = retryTimers.length;
copyPopup.dispatch('mouseleave');
assert.equal(retryTimers.length, beforeInsideLeave, 'leave while pointer inside arms no hide timer');
assert.equal(retryTimers.filter((t) => !t.cancelled).length, 0, 'no active hide timer while pointer stays inside');
dom.document.dispatch('pointermove', { clientX: 500, clientY: 500, target: copySubmenu });
const boundaryTimer = retryTimers[retryTimers.length - 1];
assert.ok(boundaryTimer && !boundaryTimer.cancelled, 'pointer leaving both sides arms bounded hide');
boundaryTimer.cancelled = true;
const timerCountBefore = retryTimers.length;
const realPopupRect = copyPopup.getBoundingClientRect;
copyPopup.getBoundingClientRect = () => ({ top: 400, left: 400, width: 200, height: 200, right: 600, bottom: 600 });
boundaryTimer.fn();
boundaryTimer.fn();
boundaryTimer.fn();
assert.equal(copyPopup.style.display, 'block', 'hide timer cannot remove popup while stale pointer is inside');
assert.equal(copyPopup.getAttribute('data-mmx-sidechat-copy-popup'), '1', 'popup marker survives boundary timer');
assert.equal(retryTimers.length, timerCountBefore, 'hide timer does not re-arm while pointer stays inside');
assert.equal(retryTimers.filter((t) => !t.cancelled).length, 0, 'no active hide timer after repeated boundary callbacks');
copyPopup.getBoundingClientRect = realPopupRect;
dom.document.dispatch('mousedown', { isTrusted: true, target: copyItem });
assert.equal(copyPopup.style.display, 'block', 'trusted mousedown inside popup keeps popup');
copyItem.dispatch('mouseup', { isTrusted: true });
copyItem.dispatch('click', { isTrusted: true });
assert.equal(clipboardWrites.length, writesBeforeSlowClick + 1, 'trusted slow click writes clipboard exactly once');
assert.equal(clipboardWrites[writesBeforeSlowClick], hiddenId, 'trusted slow click writes current session ID');
assert.equal(copyPopup.isConnected, false, 'trusted slow click removes popup');
reopenSideChatPopup();
copySubmenu.dispatch('mouseenter');
dom.document.dispatch('pointermove', { clientX: 50, clientY: 20, target: copyItem });
dom.document.dispatch('pointermove', { clientX: 500, clientY: 500, target: copySubmenu });
const outsideTimer = retryTimers[retryTimers.length - 1];
assert.ok(outsideTimer && !outsideTimer.cancelled, 'pointer leaving both sides arms bounded hide');
outsideTimer.cancelled = true;
outsideTimer.fn();
assert.equal(copyPopup.style.display, 'none', 'popup closes after pointer leaves both sides');

// Real AntD portal hides and reuses the same linked host menu node.
menuHost.className = 'sidechat-context-menu ant-dropdown-hidden';
sideChat.onSideChatContextMenu({ isTrusted: true, target: propsTabA });
sideChat.injectSideChatMenu();
assert.equal(menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'hidden linked host menu receives no item');
assert.equal(dom.document.docListenerCount('mousedown'), 1, 'hidden menu keeps close listener for retry');
menuHost.className = 'sidechat-context-menu';
runLatestRetry();
assert.equal(menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'same linked host menu reopens and injects A item');
assert.equal(dom.document.docListenerCount('mousedown'), 1, 'successful retry does not duplicate close listener');

// P2: Escape during pending retry cancels before any late menu can inject.
const escStart = retryTimers.length;
tabARef.current.popupElement = null;
sideChat.onSideChatContextMenu({ isTrusted: true, target: propsTabA });
assert.equal(dom.document.docListenerCount('mousedown'), 1, 'Escape fixture registers mousedown listener at state start');
assert.equal(dom.document.docListenerCount('keydown'), 1, 'Escape fixture registers keydown listener at state start');
const escFirstTick = activeRetryFrom(escStart);
assert.ok(escFirstTick, 'Escape fixture has pending retry timer');
escFirstTick.cancelled = true;
escFirstTick.fn();
assert.equal(dom.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'first tick with no menu still injects nothing');
const escEvent = dom.document.dispatch('keydown', { key: 'Escape' });
assert.equal(escEvent.defaultPrevented, false, 'Escape close listener does not prevent default');
assert.equal(escEvent.cancelBubble, false, 'Escape close listener does not stop propagation');
assert.equal(dom.document.docListenerCount('keydown'), 0, 'Escape clears keydown listener');
assert.equal(dom.document.docListenerCount('mousedown'), 0, 'Escape clears mousedown listener');
const escLate = visibleHost(tabARef, 'ant-dropdown-menu', '关闭当前');
dom.root.appendChild(escLate.host);
for (let i = escStart; i < retryTimers.length; i++) {
  const timer = retryTimers[i];
  timer.cancelled = true;
  timer.fn();
}
sideChat.injectSideChatMenu();
assert.equal(escLate.menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'Escape-cancelled pending retry never injects late menu');

// P2: outside mousedown during pending retry cancels too, without blocking host events.
const mdStart = retryTimers.length;
tabARef.current.popupElement = null;
sideChat.onSideChatContextMenu({ isTrusted: true, target: propsTabA });
assert.equal(dom.document.docListenerCount('mousedown'), 1, 'mousedown fixture registers listener at state start');
const mdEvent = dom.document.dispatch('mousedown', { target: dom.root });
assert.equal(mdEvent.defaultPrevented, false, 'mousedown close listener does not prevent default');
assert.equal(mdEvent.cancelBubble, false, 'mousedown close listener does not stop propagation');
assert.equal(dom.document.docListenerCount('mousedown'), 0, 'outside mousedown clears mousedown listener');
assert.equal(dom.document.docListenerCount('keydown'), 0, 'outside mousedown clears keydown listener');
for (let i = mdStart; i < retryTimers.length; i++) {
  const timer = retryTimers[i];
  timer.cancelled = true;
  timer.fn();
}
const mdLate = visibleHost(tabARef, 'ant-dropdown-menu', '关闭当前');
dom.root.appendChild(mdLate.host);
sideChat.injectSideChatMenu();
assert.equal(mdLate.menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'mousedown-cancelled pending retry never injects late menu');

// P1 counterexample: B right-click with no provable Fiber link; A menu mounts during retry.
const missingAct = 'sidechat:p1-missing';
const missingTab = propsTab('missing', missingAct);
const missingRef = { current: { nativeElement: missingTab.parentElement, popupElement: null } };
attachFiber(missingTab, {
  memoizedProps: {},
  return: {
    memoizedProps: { chat: { clientKey: missingAct, serverId: secondHiddenId } },
    return: {
      memoizedProps: { prefixCls: 'ant-tooltip', popupClassName: 'ant-tooltip' },
      ref: missingRef,
      return: null,
    },
  },
});
assert.equal(sideChat.sideChatSessionId(missingTab), secondHiddenId, 'missing-link tab resolves own session');
const p1Start = retryTimers.length;
sideChat.onSideChatContextMenu({ isTrusted: true, target: missingTab });
const aDuringB = visibleHost(tabARef, 'ant-dropdown-menu', '关闭当前');
dom.root.appendChild(aDuringB.host);
sideChat.injectSideChatMenu();
assert.equal(aDuringB.menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'B missing link never injects newly mounted A menu');
stepRetryFrom(p1Start);
assert.equal(aDuringB.menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'B retry never injects late A menu');
drainRetries(p1Start);
assert.equal(aDuringB.menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'B exhausted retry leaves A menu untouched');
assert.equal(dom.document.docListenerCount('mousedown'), 0, 'exhausted B retry clears close listener');
sideChat.injectSideChatMenu();
assert.equal(aDuringB.menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'cleared B state stays fail closed');

// Retry budget exhaustion clears state before a late linked menu appears.
const budgetStart = retryTimers.length;
tabARef.current.popupElement = null;
sideChat.onSideChatContextMenu({ isTrusted: true, target: propsTabA });
drainRetries(budgetStart);
assert.equal(dom.document.docListenerCount('mousedown'), 0, 'exhausted budget clears close listener');
const budgetLate = visibleHost(tabARef, 'ant-dropdown-menu', '关闭当前');
dom.root.appendChild(budgetLate.host);
sideChat.injectSideChatMenu();
assert.equal(budgetLate.menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'exhausted retry clears state before late linked menu');

// Popup marker cleanup preserves host popups with the same class.
const hostPopup = dom.el('div', { class: 'mavis-sidebar-copy-popup' }, ['宿主原生 popup']);
dom.root.appendChild(hostPopup);
const retain = visibleHost(tabBRef, 'sidechat-context-menu', '关闭当前');
dom.root.appendChild(retain.host);
sideChat.onSideChatContextMenu({ isTrusted: true, target: propsTabB });
sideChat.injectSideChatMenu();
assert.equal(retain.menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'retained host popup menu injects item');
assert.equal(dom.querySelectorAll(ownedPopupSelector).length, 1, 'owned popup is uniquely marked');
assert.equal(dom.querySelectorAll('.mavis-sidebar-copy-popup').length, 2, 'host popup and owned popup coexist before cleanup');
assert.equal(hostPopup.getAttribute('data-mmx-sidechat-copy-popup'), null, 'host popup has no plugin marker');
retain.host.className = 'sidechat-context-menu ant-dropdown-hidden';
sideChat.injectSideChatMenu();
assert.equal(dom.querySelectorAll(ownedPopupSelector).length, 0, 'hidden menu removes owned popup');
assert.equal(dom.querySelectorAll('.mavis-sidebar-copy-popup').length, 1, 'unrelated host popup survives cleanup');
assert.equal(dom.querySelector('.mavis-sidebar-copy-popup'), hostPopup, 'surviving popup is the host node');
assert.equal(hostPopup.isConnected, true, 'host popup stays attached');
dom.document.dispatch('keydown', { key: 'Escape' });
assert.equal(dom.document.docListenerCount('mousedown'), 0, 'Escape stops pending hidden-menu state');
hostPopup.remove();

// Session whitelist clears preserved state and owned nodes/listeners.
const whitelist = visibleHost(tabARef, 'ant-dropdown-menu', '关闭当前');
dom.root.appendChild(whitelist.host);
sideChat.onSideChatContextMenu({ isTrusted: true, target: propsTabA });
sideChat.injectSideChatMenu();
assert.equal(whitelist.menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'whitelist fixture injects item');
assert.equal(dom.querySelectorAll(ownedPopupSelector).length, 1, 'whitelist fixture owns one popup');
sideChat.setSideChatSessionIds([]);
sideChat.injectSideChatMenu();
assert.equal(whitelist.menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'session whitelist clears preserved item');
assert.equal(dom.querySelectorAll(ownedPopupSelector).length, 0, 'session whitelist cleanup removes owned popup');
assert.equal(dom.document.docListenerCount('mousedown'), 0, 'session whitelist clears close listener');
sideChat.setSideChatSessionIds([hiddenId, secondHiddenId]);
whitelist.host.remove();

// Inline display:none / visibility:hidden block injection and keep retry listener until canceled.
for (const [prop, value, label] of [['display', 'none', 'display:none'], ['visibility', 'hidden', 'visibility:hidden']]) {
  const hide = visibleHost(tabARef, 'ant-dropdown-menu', '关闭当前');
  hide.menu.style[prop] = value;
  dom.root.appendChild(hide.host);
  sideChat.onSideChatContextMenu({ isTrusted: true, target: propsTabA });
  sideChat.injectSideChatMenu();
  assert.equal(hide.menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, `${label} menu cannot receive item`);
  assert.equal(dom.querySelectorAll(ownedPopupSelector).length, 0, `${label} menu creates no owned popup`);
  assert.equal(dom.document.docListenerCount('mousedown'), 1, `${label} pending retry keeps mousedown listener`);
  hide.menu.style[prop] = '';
  sideChat.injectSideChatMenu();
  assert.equal(hide.menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, `${label} menu injects item once visible`);
  assert.equal(dom.querySelectorAll(ownedPopupSelector).length, 1, `${label} menu keeps one owned popup`);
  hide.menu.style[prop] = value;
  sideChat.injectSideChatMenu();
  assert.equal(hide.menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, `${label} cleans injected item`);
  assert.equal(dom.querySelectorAll(ownedPopupSelector).length, 0, `${label} cleans owned popup`);
  assert.equal(dom.document.docListenerCount('mousedown'), 1, `${label} still retries cleanly with close listener`);
  dom.document.dispatch('keydown', { key: 'Escape' });
  assert.equal(dom.document.docListenerCount('mousedown'), 0, `${label} Escape clears mousedown listener`);
  assert.equal(dom.document.docListenerCount('keydown'), 0, `${label} Escape clears keydown listener`);
  hide.host.remove();
}

// Animation frames with zero size / failed checkVisibility must not clear state.
const anim = visibleHost(tabARef, 'ant-dropdown-menu', '当前');
anim.menu.checkVisibility = () => false;
anim.menu.getClientRects = () => [];
anim.menu.getBoundingClientRect = () => ({ width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 });
anim.menu.style.width = '0px';
dom.root.appendChild(anim.host);
sideChat.onSideChatContextMenu({ isTrusted: true, target: propsTabA });
sideChat.injectSideChatMenu();
assert.equal(anim.menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'zero-size animated menu still receives item');
const animPopup = dom.querySelector('.mavis-sidebar-copy-popup');
assert.equal(dom.querySelectorAll(ownedPopupSelector).length, 1, 'zero-size animated menu keeps one portal');
sideChat.injectSideChatMenu();
assert.equal(anim.menu.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'observer-like recheck during zero size keeps item');
assert.ok(animPopup && animPopup.isConnected, 'observer-like recheck during zero size keeps portal');
clipboardWrites.length = 0;
dom.querySelector('.mavis-sidebar-copy-popup li[role="menuitem"]').dispatch('click', { isTrusted: true });
assert.deepEqual(clipboardWrites, [hiddenId], 'zero-size animation frame still copies session ID');
dom.document.dispatch('keydown', { key: 'Escape' });
anim.host.remove();
unrelatedMenu.remove();
// --- Fiber-linked hosts: A/B portal menus stay mounted; only the right-clicked tab's menu is eligible ---
{
  const dom2 = makeDom();
  const writes2 = [];
  const timers2 = [];
  const win2 = {
    getComputedStyle: fakeGetComputedStyle,
    setTimeout: (fn, ms) => { timers2.push({ fn, ms, cancelled: false }); return timers2.length; },
    clearTimeout: (id) => { if (timers2[id - 1]) timers2[id - 1].cancelled = true; },
  };
  const nav2 = { clipboard: { writeText: (v) => writes2.push(v) } };
  const sc2 = new Function('document', 'navigator', 'window', 'MutationObserver', `var disposed = false;\nfunction fiberOf(node) { return node && node.__reactFiber$test || null; }\n${sideChatBlock}\nreturn { setSideChatSessionIds, sideChatSessionId, injectSideChatMenu, onSideChatContextMenu, sideChatTabHostInfo };`)(dom2.document, nav2, win2, dom2.observers.MutationObserver);
  const actA = 'sidechat:link-a';
  const actB = 'sidechat:link-b';
  function linkedTab(act, sid) {
    const wrap = dom2.el('div', { class: 'ant-dropdown-trigger' });
    const tabEl = dom2.el('div', { role: 'tab', 'data-testid': `sidechat-tab-${act}` });
    wrap.appendChild(tabEl);
    dom2.root.appendChild(wrap);
    const ref = { current: { nativeElement: wrap, popupElement: null } };
    attachFiber(tabEl, {
      memoizedProps: {},
      return: {
        memoizedProps: { chat: { clientKey: act, serverId: sid } },
        return: {
          memoizedProps: { prefixCls: 'ant-dropdown', popupClassName: 'mavis-dropdown sidechat-context-menu more-items' },
          ref,
          return: null,
        },
      },
    });
    return { tab: tabEl, ref };
  }
  function realHost(closedClass, pointerEvents) {
    const host = dom2.el('div', { class: 'sidechat-context-menu ant-dropdown ' + closedClass });
    host.style.pointerEvents = pointerEvents;
    const ul = dom2.el('ul', { role: 'menu', class: 'ant-dropdown-menu' }, [dom2.el('li', { role: 'menuitem' }, ['关闭当前'])]);
    host.appendChild(ul);
    dom2.root.appendChild(host);
    return { host, menu: ul, open() { host.className = 'sidechat-context-menu ant-dropdown ant-slide-up-enter'; host.style.pointerEvents = 'auto'; }, close(closedClass, pe) { host.className = 'sidechat-context-menu ant-dropdown ' + closedClass; host.style.pointerEvents = pe || 'none'; } };
  }
  const countItems = (m) => m.querySelectorAll('[data-mmx-sidechat-copy-menu]').length;
  sc2.setSideChatSessionIds([hiddenId, secondHiddenId]);
  const A = linkedTab(actA, hiddenId);
  const B = linkedTab(actB, secondHiddenId);
  assert.equal(sc2.sideChatSessionId(A.tab), hiddenId, 'linked tab A resolves own session');
  assert.equal(sc2.sideChatSessionId(B.tab), secondHiddenId, 'linked tab B resolves own session');
  const hostA = realHost('ant-slide-up-leave ant-slide-up-leave-start', 'none');
  const hostB = realHost('leave-start', 'auto');
  A.ref.current.popupElement = hostA.host;
  B.ref.current.popupElement = hostB.host;
  assert.equal(sc2.sideChatTabHostInfo(A.tab).menu, hostA.menu, 'A tab trigger resolves A host menu');
  assert.equal(sc2.sideChatTabHostInfo(B.tab).menu, hostB.menu, 'B tab trigger resolves B host menu');

  // Both menus stay mounted closed with different closed classes; opening A must only bind A.
  sc2.onSideChatContextMenu({ isTrusted: true, target: A.tab });
  sc2.injectSideChatMenu();
  assert.equal(countItems(hostA.menu), 0, 'closed A (leave classes + pointer-events:none) is not injected');
  assert.equal(countItems(hostB.menu), 0, 'closed B (leave-start class) is not injected');
  hostA.open();
  sc2.injectSideChatMenu();
  assert.equal(countItems(hostA.menu), 1, 'open A menu gets item');
  assert.equal(countItems(hostB.menu), 0, 'B menu stays untouched while A is open');
  dom2.querySelector('.mavis-sidebar-copy-popup li[role="menuitem"]').dispatch('click', { isTrusted: true });
  assert.deepEqual(writes2, [hiddenId], 'A copy writes A session ID');

  // B right-click while A is still mounted: only B host can receive the item.
  writes2.length = 0;
  hostA.close('ant-slide-up-leave ant-slide-up-leave-start', 'none');
  sc2.onSideChatContextMenu({ isTrusted: true, target: B.tab });
  assert.equal(countItems(hostA.menu), 0, 'B contextmenu clears A item');
  hostB.open();
  sc2.injectSideChatMenu();
  assert.equal(countItems(hostA.menu), 0, 'A closed menu never receives B item');
  assert.equal(countItems(hostB.menu), 1, 'B open menu receives B item');
  dom2.querySelector('.mavis-sidebar-copy-popup li[role="menuitem"]').dispatch('click', { isTrusted: true });
  assert.deepEqual(writes2, [secondHiddenId], 'B copy writes B session ID');

  // A -> B -> A with both menus mounted.
  writes2.length = 0;
  hostB.close('leave-start', 'none');
  sc2.onSideChatContextMenu({ isTrusted: true, target: A.tab });
  hostA.open();
  sc2.injectSideChatMenu();
  assert.equal(countItems(hostA.menu), 1, 'A->B->A reinjects A menu only');
  assert.equal(countItems(hostB.menu), 0, 'A->B->A leaves closed B untouched');
  dom2.querySelector('.mavis-sidebar-copy-popup li[role="menuitem"]').dispatch('click', { isTrusted: true });
  assert.deepEqual(writes2, [hiddenId], 'A->B->A copy writes A session ID');
  hostB.open();
  sc2.onSideChatContextMenu({ isTrusted: true, target: B.tab });
  hostA.close('ant-slide-up-leave ant-slide-up-leave-start', 'none');
  sc2.injectSideChatMenu();
  assert.equal(countItems(hostA.menu), 0, 'B right-click removes A item while A still mounted');
  assert.equal(countItems(hostB.menu), 1, 'B right-click injects B menu while A closed');

  // P1 delayed mount: B popup rebuilt (ref null) while A is open; retries never touch A.
  writes2.length = 0;
  hostA.open();
  hostB.host.remove();
  B.ref.current.popupElement = null;
  const timersBefore = timers2.length;
  sc2.onSideChatContextMenu({ isTrusted: true, target: B.tab });
  assert.equal(countItems(hostA.menu), 0, 'B delayed mount clears old A item');
  for (let n = 0; n < 3; n++) {
    const t = timers2[timers2.length - 1];
    assert.ok(t && !t.cancelled, 'B linked host waits with bounded retry');
    t.cancelled = true;
    t.fn();
    assert.equal(countItems(hostA.menu), 0, 'B retry never injects visible old A menu');
  }
  const hostB2 = realHost('ant-slide-up-enter', 'auto');
  B.ref.current.popupElement = hostB2.host;
  const retry = timers2[timers2.length - 1];
  assert.ok(retry && !retry.cancelled, 'retry still active for rebuilt B host');
  retry.cancelled = true;
  retry.fn();
  assert.equal(countItems(hostB2.menu), 1, 'retry binds rebuilt B host from current tab link');
  assert.equal(countItems(hostA.menu), 0, 'rebuilt B host never touches A');
  dom2.querySelector('.mavis-sidebar-copy-popup li[role="menuitem"]').dispatch('click', { isTrusted: true });
  assert.deepEqual(writes2, [secondHiddenId], 'rebuilt B host copies B session ID');

  // Host rebuild with new node identity: old item leaves, new node gets item, still only B.
  writes2.length = 0;
  const hostB3 = realHost('ant-slide-up-enter', 'auto');
  B.ref.current.popupElement = hostB3.host;
  sc2.onSideChatContextMenu({ isTrusted: true, target: B.tab });
  sc2.injectSideChatMenu();
  assert.equal(countItems(hostB2.menu), 0, 'replaced B host drops stale item');
  assert.equal(countItems(hostB3.menu), 1, 'new B host binds from current tab link');
  assert.equal(countItems(hostA.menu), 0, 'host rebuild leaves A untouched');
  dom2.querySelector('.mavis-sidebar-copy-popup li[role="menuitem"]').dispatch('click', { isTrusted: true });
  assert.deepEqual(writes2, [secondHiddenId], 'new B host copies B session ID');
  assert.ok(timersBefore >= 0);
}

// --- Fiber edge cases: marker location, tooltip trigger, linked host loss ---
{
  const dom3 = makeDom();
  const writes3 = [];
  const timers3 = [];
  const win3 = {
    getComputedStyle: fakeGetComputedStyle,
    setTimeout: (fn, ms) => { timers3.push({ fn, ms, cancelled: false }); return timers3.length; },
    clearTimeout: (id) => { if (timers3[id - 1]) timers3[id - 1].cancelled = true; },
  };
  const nav3 = { clipboard: { writeText: (v) => writes3.push(v) } };
  const sc3 = new Function('document', 'navigator', 'window', 'MutationObserver', `var disposed = false;\nfunction fiberOf(node) { return node && node.__reactFiber$test || null; }\n${sideChatBlock}\nreturn { setSideChatSessionIds, sideChatSessionId, injectSideChatMenu, onSideChatContextMenu, sideChatTabHostInfo };`)(dom3.document, nav3, win3, dom3.observers.MutationObserver);
  sc3.setSideChatSessionIds([hiddenId, secondHiddenId]);
  const countItems = (m) => m.querySelectorAll('[data-mmx-sidechat-copy-menu]').length;
  const activeTimer = () => {
    const t = timers3[timers3.length - 1];
    return t && !t.cancelled ? t : null;
  };
  const runActiveTimer = () => {
    const t = activeTimer();
    assert.ok(t, 'expected active retry timer');
    t.cancelled = true;
    t.fn();
  };
  function makeHost(wrapClass, ulClass) {
    const host = dom3.el('div', { class: wrapClass });
    host.style.pointerEvents = 'auto';
    const ul = dom3.el('ul', { role: 'menu', class: ulClass }, [dom3.el('li', { role: 'menuitem' }, ['复制'])]);
    host.appendChild(ul);
    dom3.root.appendChild(host);
    return { host, menu: ul };
  }
  function makeTab(act, sid, specs) {
    const wrap = dom3.el('div', { class: 'ant-dropdown-trigger' });
    const tabEl = dom3.el('div', { role: 'tab', 'data-testid': `sidechat-tab-${act}` });
    wrap.appendChild(tabEl);
    dom3.root.appendChild(wrap);
    let next = { memoizedProps: { chat: { clientKey: act, serverId: sid } }, return: null };
    const refs = [];
    for (let i = specs.length - 1; i >= 0; i--) {
      const ref = { current: { nativeElement: wrap, popupElement: specs[i].popup || null } };
      refs[i] = ref;
      next = { memoizedProps: specs[i].props || {}, ref, return: next };
    }
    attachFiber(tabEl, { memoizedProps: {}, return: next });
    return { tab: tabEl, refs };
  }

  // Wrapper without marker + inner ul marker: linked lookup must return the selector-matched ul.
  const hostC = makeHost('ant-dropdown mavis-dropdown', 'sidechat-context-menu ant-dropdown-menu');
  const tabC = makeTab('sidechat:link-c', hiddenId, [{ props: { prefixCls: 'ant-dropdown' }, popup: hostC.host }]);
  assert.deepEqual(sc3.sideChatTabHostInfo(tabC.tab), { hasTrigger: true, linked: true, menu: hostC.menu }, 'wrapper without marker resolves inner ul marker');
  sc3.onSideChatContextMenu({ isTrusted: true, target: tabC.tab });
  sc3.injectSideChatMenu();
  assert.equal(countItems(hostC.menu), 1, 'inner ul marker receives injected item');

  // Wrapper marker with plain inner role=menu: marker is enough and menu is the inner ul.
  const hostD = makeHost('sidechat-context-menu ant-dropdown', 'ant-dropdown-menu');
  const tabD = makeTab('sidechat:link-d', secondHiddenId, [{ props: { prefixCls: 'ant-dropdown' }, popup: hostD.host }]);
  assert.deepEqual(sc3.sideChatTabHostInfo(tabD.tab), { hasTrigger: true, linked: true, menu: hostD.menu }, 'wrapper marker resolves inner role=menu');

  // Shared ancestor trigger carrying two SideChat tabs is ambiguous: both tabs fail closed.
  const sharedHost = makeHost('sidechat-context-menu ant-dropdown', 'sidechat-context-menu ant-dropdown-menu');
  const sharedWrap = dom3.el('div', { class: 'ant-dropdown-trigger' });
  dom3.root.appendChild(sharedWrap);
  const sharedTabA = dom3.el('div', { role: 'tab', 'data-testid': 'sidechat-tab-sidechat:shared-a' });
  const sharedTabB = dom3.el('div', { role: 'tab', 'data-testid': 'sidechat-tab-sidechat:shared-b' });
  sharedWrap.appendChild(sharedTabA);
  sharedWrap.appendChild(sharedTabB);
  const sharedRef = { current: { nativeElement: sharedWrap, popupElement: sharedHost.host } };
  for (const tabEl of [sharedTabA, sharedTabB]) {
    attachFiber(tabEl, {
      memoizedProps: {},
      return: { memoizedProps: { prefixCls: 'ant-dropdown', popupClassName: 'sidechat-context-menu' }, ref: sharedRef },
    });
  }
  assert.deepEqual(sc3.sideChatTabHostInfo(sharedTabA), { hasTrigger: false, linked: false, menu: null }, 'shared trigger fails closed for tab A');
  assert.deepEqual(sc3.sideChatTabHostInfo(sharedTabB), { hasTrigger: false, linked: false, menu: null }, 'shared trigger fails closed for tab B');
  sc3.onSideChatContextMenu({ isTrusted: true, target: sharedTabA });
  sc3.injectSideChatMenu();
  assert.equal(countItems(sharedHost.menu), 0, 'shared trigger injects no item for tab A');
  assert.equal(dom3.querySelectorAll(ownedPopupSelector).length, 0, 'shared trigger mounts no owned popup for tab A');
  dom3.document.dispatch('keydown', { key: 'Escape' });
  sc3.onSideChatContextMenu({ isTrusted: true, target: sharedTabB });
  sc3.injectSideChatMenu();
  assert.equal(countItems(sharedHost.menu), 0, 'shared trigger injects no item for tab B');
  assert.equal(dom3.querySelectorAll(ownedPopupSelector).length, 0, 'shared trigger mounts no owned popup for tab B');
  dom3.document.dispatch('keydown', { key: 'Escape' });

  // Tooltip trigger must not claim hasTrigger; missing popupElement keeps retry alive and binds later.
  const hostA = makeHost('ant-dropdown', 'sidechat-context-menu ant-dropdown-menu');
  const tabA = makeTab('sidechat:link-a', hiddenId, [{ props: { prefixCls: 'ant-dropdown', popupClassName: 'sidechat-context-menu' }, popup: hostA.host }]);
  sc3.onSideChatContextMenu({ isTrusted: true, target: tabA.tab });
  sc3.injectSideChatMenu();
  assert.equal(countItems(hostA.menu), 1, 'A menu gets item before B test');
  const tooltip = dom3.el('div', { class: 'ant-tooltip' }, [dom3.el('div', { class: 'ant-tooltip-inner' })]);
  dom3.root.appendChild(tooltip);
  const tabB = makeTab('sidechat:link-b', secondHiddenId, [
    { props: { prefixCls: 'ant-tooltip', popupClassName: 'ant-tooltip' }, popup: tooltip },
    { props: { prefixCls: 'ant-dropdown' }, popup: null },
  ]);
  assert.deepEqual(sc3.sideChatTabHostInfo(tabB.tab), { hasTrigger: false, linked: false, menu: null }, 'tooltip trigger is not a context trigger');
  sc3.onSideChatContextMenu({ isTrusted: true, target: tabB.tab });
  sc3.injectSideChatMenu();
  assert.equal(countItems(hostA.menu), 0, 'B contextmenu clears A item');
  assert.ok(activeTimer(), 'B missing popup keeps bounded retry');
  runActiveTimer();
  assert.equal(countItems(hostA.menu), 0, 'B retry never injects another tab menu');
  const hostB = makeHost('ant-dropdown mavis-dropdown', 'sidechat-context-menu ant-dropdown-menu');
  tabB.refs[1].current.popupElement = hostB.host;
  runActiveTimer();
  assert.equal(countItems(hostB.menu), 1, 'retry binds B menu once popupElement mounts');
  assert.equal(countItems(hostA.menu), 0, 'B mount leaves A untouched');
  writes3.length = 0;
  dom3.querySelector('.mavis-sidebar-copy-popup li[role="menuitem"]').dispatch('click', { isTrusted: true });
  assert.deepEqual(writes3, [secondHiddenId], 'B recovered host copies B session ID');

  // Linked injected host briefly loses its ref: bounded retry recovers, observer noise cannot reset it.
  const hostE = makeHost('ant-dropdown mavis-dropdown', 'sidechat-context-menu ant-dropdown-menu');
  const tabE = makeTab('sidechat:link-e', hiddenId, [{ props: { prefixCls: 'ant-dropdown', popupClassName: 'mavis-dropdown sidechat-context-menu more-items' }, popup: hostE.host }]);
  sc3.onSideChatContextMenu({ isTrusted: true, target: tabE.tab });
  sc3.injectSideChatMenu();
  assert.equal(countItems(hostE.menu), 1, 'linked E host gets item');
  assert.equal(activeTimer(), null, 'successful inject clears retry');
  tabE.refs[0].current.popupElement = null;
  const timersBeforeLoss = timers3.length;
  sc3.injectSideChatMenu();
  assert.equal(countItems(hostE.menu), 0, 'lost linked host drops stale item');
  assert.ok(activeTimer(), 'lost linked host restarts bounded retry');
  const timersAfterLoss = timers3.length;
  assert.equal(timersAfterLoss, timersBeforeLoss + 1, 'one deduped retry timer scheduled');
  for (let n = 0; n < 50; n++) sc3.injectSideChatMenu();
  assert.equal(timers3.length, timersAfterLoss, 'repeated mutation injects never reset or duplicate retry timer');
  const hostE2 = makeHost('ant-dropdown mavis-dropdown', 'sidechat-context-menu ant-dropdown-menu');
  tabE.refs[0].current.popupElement = hostE2.host;
  runActiveTimer();
  assert.equal(countItems(hostE2.menu), 1, 'lost linked host recovers on retry');
  assert.equal(countItems(hostE.menu), 0, 'old host stays untouched after recovery');
  writes3.length = 0;
  dom3.querySelector('.mavis-sidebar-copy-popup li[role="menuitem"]').dispatch('click', { isTrusted: true });
  assert.deepEqual(writes3, [hiddenId], 'recovered host copies right session');

  // Exhausted budget clears state; later injects must not restart an unbounded loop.
  tabE.refs[0].current.popupElement = null;
  sc3.onSideChatContextMenu({ isTrusted: true, target: tabE.tab });
  sc3.injectSideChatMenu();
  assert.ok(activeTimer(), 'lost after recovery restarts bounded retry');
  let ticks = 0;
  for (let i = 0; i < 40; i++) {
    const t = activeTimer();
    if (!t) break;
    t.cancelled = true;
    t.fn();
    ticks += 1;
  }
  assert.equal(ticks, 24, 'retry budget is bounded to 24 ticks');
  assert.equal(activeTimer(), null, 'retry stops after budget exhaustion');
  const timersAfterExhaust = timers3.length;
  sc3.injectSideChatMenu();
  sc3.injectSideChatMenu();
  assert.equal(timers3.length, timersAfterExhaust, 'exhausted state never schedules another retry');
}

// --- Trusted pointerdown inside owned popup survives host menu close until click ---
{
  const dom4 = makeDom();
  const writes4 = [];
  const timers4 = [];
  const win4 = {
    getComputedStyle: fakeGetComputedStyle,
    setTimeout: (fn, ms) => { timers4.push({ fn, ms, cancelled: false }); return timers4.length; },
    clearTimeout: (id) => { if (timers4[id - 1]) timers4[id - 1].cancelled = true; },
    innerWidth: 1024,
    innerHeight: 768,
  };
  const nav4 = { clipboard: { writeText: (v) => writes4.push(v) } };
  const sc4 = new Function('document', 'navigator', 'window', 'MutationObserver', `var disposed = false;\nfunction fiberOf(node) { return node && node.__reactFiber$test || null; }\n${sideChatBlock}\nreturn { setSideChatSessionIds, injectSideChatMenu, onSideChatContextMenu };`)(dom4.document, nav4, win4, dom4.observers.MutationObserver);
  const wrap4 = dom4.el('div', { class: 'ant-dropdown-trigger' });
  const tab4 = dom4.el('div', { role: 'tab', 'data-testid': 'sidechat-tab-sidechat:pointer' });
  wrap4.appendChild(tab4);
  dom4.root.appendChild(wrap4);
  const ref4 = { current: { nativeElement: wrap4, popupElement: null } };
  attachFiber(tab4, {
    memoizedProps: {},
    return: {
      memoizedProps: { chat: { clientKey: 'sidechat:pointer', serverId: hiddenId } },
      return: {
        memoizedProps: { prefixCls: 'ant-dropdown', popupClassName: 'mavis-dropdown sidechat-context-menu' },
        ref: ref4,
        return: null,
      },
    },
  });
  const host4 = dom4.el('div', { class: 'sidechat-context-menu ant-dropdown ant-slide-up-enter' });
  const menu4 = dom4.el('ul', { role: 'menu', class: 'ant-dropdown-menu' }, [dom4.el('li', { role: 'menuitem' }, ['关闭当前'])]);
  host4.appendChild(menu4);
  dom4.root.appendChild(host4);
  ref4.current.popupElement = host4;
  sc4.setSideChatSessionIds([hiddenId]);
  const outside4 = dom4.el('div');
  dom4.root.appendChild(outside4);
  function open4() {
    sc4.onSideChatContextMenu({ isTrusted: true, target: tab4 });
    sc4.injectSideChatMenu();
    const submenu = dom4.querySelector('[data-mmx-sidechat-copy-menu]');
    const popup = dom4.querySelector('.mavis-sidebar-copy-popup');
    const item = popup.querySelector('li[role="menuitem"]');
    submenu.getBoundingClientRect = () => ({ left: 100, top: 80, right: 300, bottom: 112, width: 200, height: 32 });
    popup.getBoundingClientRect = () => ({ left: 302, top: 80, right: 462, bottom: 120, width: 160, height: 40 });
    submenu.dispatch('mouseenter');
    return { submenu, popup, item };
  }
  function showHost4() {
    host4.className = 'sidechat-context-menu ant-dropdown ant-slide-up-enter';
    host4.style.pointerEvents = 'auto';
  }
  function hideHost4() {
    host4.className = 'sidechat-context-menu ant-dropdown-hidden';
    host4.style.pointerEvents = 'none';
    // Same call the host MutationObserver makes once the native menu switches to leave.
    sc4.injectSideChatMenu();
  }

  // pointerdown inside popup -> host menu hides/observer reinjects -> popup survives -> click copies + cleans.
  showHost4();
  let { popup, item } = open4();
  item.dispatch('pointerdown', { isTrusted: true, target: item });
  hideHost4();
  assert.equal(popup.isConnected, true, 'popup survives host menu hide after trusted popup pointerdown');
  assert.equal(item.isConnected, true, 'copy item survives host menu hide after trusted popup pointerdown');
  assert.equal(dom4.querySelectorAll(ownedPopupSelector).length, 1, 'one owned popup survives pointerdown window');
  assert.equal(menu4.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 1, 'injected host item survives pointerdown window');
  item.dispatch('mouseup', { isTrusted: true, target: item });
  item.dispatch('click', { isTrusted: true, target: item });
  assert.deepEqual(writes4, [hiddenId], 'trusted click after pointerdown writes exact hidden session ID');
  assert.equal(popup.isConnected, false, 'click removes owned popup');
  assert.equal(dom4.querySelectorAll(ownedPopupSelector).length, 0, 'click leaves no owned popup portal');
  assert.equal(dom4.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'click removes injected menu item');
  assert.equal(dom4.document.docListenerCount('mousedown'), 0, 'click clears mousedown listener');
  assert.equal(dom4.document.docListenerCount('keydown'), 0, 'click clears keydown listener');
  assert.equal(dom4.document.docListenerCount('pointerup'), 0, 'click clears pointerup listener');
  assert.equal(dom4.document.docListenerCount('pointercancel'), 0, 'click clears pointercancel listener');
  assert.equal(dom4.document.docListenerCount('pointermove'), 0, 'click clears pointermove listener');
  assert.equal(timers4.filter((t) => !t.cancelled).length, 0, 'click leaves no pending timers');

  // pointercancel clears pending flag and popup.
  writes4.length = 0;
  showHost4();
  ({ popup, item } = open4());
  item.dispatch('pointerdown', { isTrusted: true, target: item });
  hideHost4();
  dom4.document.dispatch('pointercancel', { isTrusted: true, target: item });
  assert.equal(popup.isConnected, false, 'pointercancel removes held popup');
  assert.equal(dom4.querySelectorAll(ownedPopupSelector).length, 0, 'pointercancel leaves no owned popup');
  assert.equal(dom4.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'pointercancel removes injected menu item');
  assert.equal(dom4.document.docListenerCount('mousedown'), 0, 'pointercancel clears close listeners');
  assert.deepEqual(writes4, [], 'pointercancel never writes clipboard');

  // pointerup outside popup clears pending flag and popup.
  showHost4();
  ({ popup, item } = open4());
  item.dispatch('pointerdown', { isTrusted: true, target: item });
  hideHost4();
  dom4.document.dispatch('pointerup', { isTrusted: true, target: outside4 });
  assert.equal(popup.isConnected, false, 'external pointerup removes held popup');
  assert.equal(dom4.querySelectorAll(ownedPopupSelector).length, 0, 'external pointerup leaves no owned popup');
  assert.equal(dom4.document.docListenerCount('mousedown'), 0, 'external pointerup clears close listeners');

  // pointerup inside popup without click: 0ms fallback cleans up pending flag and popup.
  showHost4();
  ({ popup, item } = open4());
  item.dispatch('pointerdown', { isTrusted: true, target: item });
  hideHost4();
  dom4.document.dispatch('pointerup', { isTrusted: true, target: item });
  assert.equal(popup.isConnected, true, 'pointerup inside popup keeps popup through same-task click');
  const clickFallback = timers4[timers4.length - 1];
  assert.ok(clickFallback && clickFallback.ms === 0 && !clickFallback.cancelled, 'pointerup inside arms 0ms click fallback');
  clickFallback.cancelled = true;
  clickFallback.fn();
  assert.equal(popup.isConnected, false, 'click fallback removes popup when no click follows');
  assert.equal(dom4.querySelectorAll(ownedPopupSelector).length, 0, 'click fallback leaves no owned popup');
  assert.deepEqual(writes4, [], 'pointerup without click never writes clipboard');

  // Untrusted pointerdown does not retain popup: normal host hide still cleans immediately.
  showHost4();
  ({ popup, item } = open4());
  item.dispatch('pointerdown', { isTrusted: false, target: item });
  hideHost4();
  assert.equal(popup.isConnected, false, 'untrusted pointerdown does not retain popup');
  assert.equal(dom4.querySelectorAll('[data-mmx-sidechat-copy-menu]').length, 0, 'untrusted pointerdown keeps normal cleanup');

  // External mousedown during pointerdown window still closes popup.
  showHost4();
  ({ popup, item } = open4());
  item.dispatch('pointerdown', { isTrusted: true, target: item });
  hideHost4();
  dom4.document.dispatch('mousedown', { isTrusted: true, target: outside4 });
  assert.equal(popup.isConnected, false, 'external mousedown closes held popup');
  assert.equal(dom4.querySelectorAll(ownedPopupSelector).length, 0, 'external mousedown leaves no owned popup');
}

console.log('PASS side-chat-copy-id assertions');
