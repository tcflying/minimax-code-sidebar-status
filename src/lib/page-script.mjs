// mmx-status :: lib/page-script.mjs
// Builds the JavaScript that is evaluated inside the MiniMax Code renderer.
//
// The page-side code is intentionally self-contained and idempotent:
//  - every node it creates is tagged with data-mmx-dot so it can be found and
//    removed later (full reversibility, no app.asar change);
//  - a MutationObserver re-applies the dots whenever React re-renders the
//    sidebar, because React will happily blow away unknown children;
//  - it never deletes or rewrites a node the app owns.

export const MARK = 'data-mmx-dot';
export const STYLE_ID = 'mmx-status-style';
export const GLOBAL = '__mmxStatus';
export const SUMMARY_ID = 'mmx-running-summary';

const PAGE_FN = String.raw`
function __mmxStatusMain(cfg) {
  var MARK = cfg.mark;
  var GLOBAL = cfg.global;
  var SUMMARY_ID = cfg.summaryId;
  var previous = window[GLOBAL];
  if (previous && typeof previous.dispose === 'function') previous.dispose();

  // The app://./archon target exists as soon as the renderer process is up, but
  // the document may still have no body. Observing null throws a TypeError and
  // kills the whole bootstrap, so wait for a real mount point first.
  function mountPoint(timeoutMs) {
    var deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (document.body) return document.body;
      if (document.documentElement) return document.documentElement;
      sleepSync(50);
    }
    return null;
  }
  // Busy-wait helper: the page-side code must stay synchronous because
  // Runtime.evaluate is invoked without awaiting a promise in some paths.
  function sleepSync(ms) {
    var end = Date.now() + ms;
    while (Date.now() < end) { /* spin */ }
  }

  var mount = mountPoint(15000);
  if (!mount) return { ok: false, reason: 'no-document-body' };

  // A13: 最后一次【服务器】刷新进入本页面的时刻。
  //
  // daemon 每 intervalMs 调一次 a.refresh()。它掉线时页面什么都不会变，而"没变"
  // 恰恰是最有欺骗性的那种状态：点还是青绿的、数字还是对的，只是它们已经过期了。
  // 所以这一趟要有一个能被问出来的时间戳。
  //
  // 初始化取 daemon 随 cfg 送来的 sentAt，没有【可用的】就退回注入那一刻的页面
  // 时间。> 0 这个条件是承重的：出厂默认是 sentAt: 0，而 0 是一个合法的数字，
  // 只判 typeof/isFinite 会让所有没有 daemon 的调用方（debug-guard、verify-*、
  // 离线套件）把 lastRefreshAt 钉在 1970，于是汇总条一上来就永远写着"信号 N 秒
  // 未更新"——一个假的过期提示比没有提示更糟。
  var lastRefreshAt = (typeof cfg.sentAt === 'number' && isFinite(cfg.sentAt) && cfg.sentAt > 0)
    ? cfg.sentAt : Date.now();

  // ---------- styles ----------
  var style = document.getElementById(cfg.styleId);
  if (!style) {
    // The selected button carries the bare class, without its hover variant.
    var selectedButton = 'button.bg-bg_interaction_tertiary_hover'
      + ':not([class*="hover:bg-bg_interaction_tertiary_hover"])';
    // Resolve each theme's solid hex separately. Translucent overrides keep the theme ink.
    function activeInk(bg) {
      var hex = String(bg).trim();
      var pair = /^light-dark\((#[a-f0-9]{6}),(#[a-f0-9]{6})\)$/i.exec(hex);
      if (pair) return 'light-dark(' + activeInk(pair[1]) + ',' + activeInk(pair[2]) + ')';
      if (!/^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i.test(hex)) return null;
      if (hex.length === 4) hex = hex.replace(/[a-f0-9]/gi, '$&$&');
      var rgb = hex.slice(1).match(/../g).map(function (pair) {
        var c = parseInt(pair, 16) / 255;
        return c <= .04045 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4);
      });
      return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2] > Math.sqrt(.0525) - .05 ? '#000' : '#fff';
    }
    var statusButton = 'button:has(span.flex-1.truncate),button.mavis-sidebar-item:has(>div.min-w-0.flex-1.transition-all)';
    var activeText = activeInk(cfg.activeBg), hoverText = activeInk(cfg.activeBgHover);
    function activeColors(pseudo, ink) {
      if (!activeText && !hoverText) return '';
      var normal = '[data-session-id] ' + selectedButton + pseudo;
      var pinned = '#mmx-super-pins .mmx-super-active' + pseudo;
      var text = ink || 'var(--mmx-ink)';
      // Follow the title's contrast choice for each theme. Translucent backgrounds inherit the host palette.
      function marker(bright, dark) {
        return ink ? ink.replace('#fff', bright).replace('#000', dark) : 'inherit';
      }
      return normal + ',' + pinned + '{--mmx-title:' + text + ';color:' + text + '}'
        + normal + ' ~ [data-mmx-super-toggle],' + pinned + ' [data-mmx-super-toggle]'
        + '{color:' + (ink || 'light-dark(#4676b6,#94bdf5)') + '}'
        + normal + ':has(span.flex-1.truncate):focus-visible,' + normal + ' ~ [data-mmx-super-toggle]:focus-visible,'
        + pinned + ' button:focus-visible{outline-color:' + (ink ? 'currentColor' : 'var(--mmx-active-bar)') + '}'
        + '[data-session-id]:has(' + selectedButton + pseudo + ') > [' + MARK + '],' + pinned
        + '{--mmx-run:' + marker('#6fffe3', '#004840') + ';--mmx-wait:' + marker('#ffdf73', '#673800')
        + ';--mmx-error:' + marker('#ffb5c2', '#8c1134') + ';--mmx-paused:' + marker('#e4d4ff', '#491b77')
        + ';--mmx-done:' + marker('#d7e0ee', '#39445a') + '}';
    }
    style = document.createElement('style');
    style.id = cfg.styleId;
    style.textContent = [
      // ---- base dot (paused / error / done) -------------------------------
      // Small and quiet on purpose. Measured on the real sidebar: 66 paused +
      // 21 error against 1 running. When every state is the same shape, the
      // one row the user actually cares about is outvoted by 87 grey peers.
      '[' + MARK + ']{',
      '  position:absolute;',
      '  left:' + cfg.offsetX + 'px;',
      '  top:50%;',
      '  transform:translateY(-50%);',
      '  width:6px;height:6px;border-radius:9999px;',
      // pointer-events:none —— dot 不再收指针事件（2026-10-09 F4b 改回）。
      //
      // 改回的原因是一条实测：F4 已经把 title 写在 dot 上、并且把 pointer-events
      // 切成 auto + cursor:help，CDP 复核也确实是 pe=auto/cur=help/title=正在运行
      // （真机，archon 页 89 个点抽样）。可主上在真机上悬停【弹不出提示】。量了
      // 才发现根因不是 CSS，是几何：dot 只有 6px×6px（error 桶 8px×8px，running
      // 桶是 4px 宽的竖条），还绝对定位在行内左缘 left:cfg.offsetX（默认 4px）
      // 处，实测 getBoundingClientRect().width === 4。鼠标的物理光标停不进这么
      // 一条 4px 宽的竖条——title 在、属性对、热区小到没人能命中，于是"语义永远
      // 到不了鼠标"。让一个 4px 的元素承担悬停提示，本身就是错的分工。
      //
      // 修法是把提示挂到【整行】（见 apply() 里的 applyRowTitle）：整行是宿主
      // button 铺满行宽，热区是整行而不是 4px，鼠标随便停上去都弹得出来。
      //
      // 这次改回顺带【消掉】了 F4 登记的那条代价。F4 注释第 2 条写过：dot 开
      // pointer-events 后命中测试更深，会截获它压住的那条带子——行首 x∈[4,8)
      // 原本点得到会话，现在被 dot 接走，"选中该会话请点行中部"。行级 title
      // 已经覆盖了悬停需求，dot 就没有理由再收事件，于是那 4px 条带重新落回
      // 宿主 button，F4 的取舍不再成立。
      //
      // dot 的 title / aria-label 一律保留（读屏仍然读得到那个语义名），视觉上的
      // 颜色与形状也一个字没动。
      //
      // 下面两条不受本次改动影响，仍然各自独立：红色悬停锁顶按钮
      // （.mmx-toplock-btn）自己的规则仍是 pointer-events:auto + cursor:pointer；
      // 汇总条那一条 pointer-events:none 也是刻意的（压在置顶区头上会挡住点击）。
      '  pointer-events:none;',
      '}',
      '[' + MARK + '][data-mmx-bucket="paused"]{ background:var(--mmx-paused); }',
      '[' + MARK + '][data-mmx-bucket="error"]{ background:var(--mmx-error); width:8px;height:8px; }',
      '[' + MARK + '][data-mmx-bucket="done"]{ background:var(--mmx-done); }',

      // One gently pulsing bar per live row.
      '[' + MARK + '][data-mmx-bucket="running"],[' + MARK + '][data-mmx-bucket="waiting"]{',
      '  width:4px;height:calc(100% - 6px);',
      '  top:3px;transform:none;',
      '  border-radius:9999px;',
      '  background:var(--mmx-run);z-index:3;',
      '  animation:__mmxBar 1.6s ease-in-out infinite;',
      '}',
      '[' + MARK + '][data-mmx-bucket="waiting"]{background:var(--mmx-wait);animation-duration:2.2s}',
      '@keyframes __mmxBar{0%,100%{opacity:.78}50%{opacity:1}}',

      // Target the title itself so host wrappers, locks and stars keep their own colours.
      '[data-session-id] button span.flex-1.truncate{color:var(--mmx-title,var(--mmx-ink))!important}',

      '[data-mmx-nav-hidden]{display:none!important}',
      '[data-mmx-nav-anchor]{display:flex;align-items:center;gap:2px}',
      '[data-mmx-nav-anchor]>:first-child{flex:1;min-width:0}',
      '[data-mmx-nav-toggle]{flex:none;width:22px;height:22px;padding:0;border:0;border-radius:5px;background:transparent;color:inherit;cursor:pointer}',
      '[data-mmx-nav-toggle]:hover{background:var(--mmx-hover)}',
      '[data-mmx-nav-toggle]:focus-visible{outline:2px solid var(--mmx-active-bar)}',
      '[data-mmx-nav-toggle]::before{content:"⌄"}',
      '[data-mmx-nav-toggle][aria-expanded="true"]::before{content:"⌃"}',

      // ---- running summary and pinned-list control ----
      '#' + SUMMARY_ID + '{',
      '  display:flex;align-items:center;flex-wrap:wrap;gap:2px 6px;',
      '  min-height:23px;flex:none;margin:0 0 3px 6px;padding:4px 7px;box-sizing:border-box;',
      '  border-radius:7px;',
      '  background:light-dark(rgba(15,159,143,.08),rgba(44,193,174,.12));',
      '  box-shadow:inset 0 0 0 1px rgba(20,155,142,.19);',
      '  color:var(--mmx-summary-text);font-size:15px;font-weight:800;line-height:18px;',
      '  pointer-events:none;white-space:normal;overflow-wrap:anywhere;',
      '}',
      '#' + SUMMARY_ID + ' span{white-space:nowrap;}',
      '#' + SUMMARY_ID + ' b{font-weight:800}',
      '#' + SUMMARY_ID + '[data-mmx-empty="1"]{ display:none; }',
      '#' + SUMMARY_ID + ' i{',
      '  width:3px;height:13px;border-radius:2px;flex:none;',
      '  background:var(--mmx-run);animation:__mmxBlink 1.2s ease-in-out infinite;',
      '}',
      '@keyframes __mmxBlink{0%,100%{opacity:1}50%{opacity:.72}}',
      '#' + SUMMARY_ID + ' [data-mmx-subagents],#' + SUMMARY_ID + ' [data-mmx-wait]{',
      '  padding-left:6px;border-left:1px solid currentColor;',
      '}',
      '[data-mmx-pinned-collapse]{background:var(--mmx-mist);color:var(--mmx-heading);box-shadow:inset 0 0 0 1px var(--mmx-edge)}',
      '[data-mmx-pinned-collapse]:hover{background:light-dark(#d7e9ff,#25456b)}',

      // ---- selected (active) session row background override ----
      '[data-session-id] ' + selectedButton + '{',
      '  background-color: var(--mmx-active-bg) !important;',
      '  box-shadow: inset 3px 0 0 0 var(--mmx-active-bar, transparent);',
      '}',
      '[data-session-id] ' + selectedButton + ':hover{',
      '  background-color: var(--mmx-active-bg-hover) !important;',
      '}',
      '#mmx-super-pins{margin:2px 0 6px;border-radius:10px;background:var(--mmx-mist);box-shadow:inset 0 0 0 1px var(--mmx-edge);padding:2px 0;min-width:0;font:inherit;color:var(--mmx-ink)}',
      '#mmx-super-pins>div{display:flex;align-items:center;height:30px;border-radius:8px;min-width:0}',
      '#mmx-super-pins>div:first-child{color:var(--mmx-heading);padding:0 10px;font-size:13px;font-weight:600;gap:10px;white-space:nowrap}',
      '#mmx-super-pins>div:first-child span{font-size:12px;font-weight:400;opacity:.72;overflow:hidden;text-overflow:ellipsis}',
      '#mmx-super-pins:has([data-mmx-super-id])>div:first-child span:not(.mmx-super-warning){display:none}',
      '#mmx-super-pins>div:first-child .mmx-super-warning{color:light-dark(#b52e42,#ffa1ac);opacity:1}',
      '[data-pinned-section] [data-session-id][data-mmx-super-source]{display:none!important}',
      '#mmx-super-pins button,[data-mmx-super-toggle]{font:inherit;color:inherit;cursor:pointer;border:0;background:none;border-radius:7px;height:30px}',
      '[data-mmx-super-id]>button:first-child{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left;padding:0 8px 0 14px}',
      '#mmx-super-pins [data-mmx-super-id]>button:first-child{cursor:grab;user-select:none}',
      '#mmx-super-pins [data-mmx-super-id][data-mmx-super-editing]>button{display:none}',
      '[data-pinned-section] [data-session-id][data-mmx-super-source][data-mmx-super-editing-row]{display:block!important;position:fixed!important;z-index:10!important;margin:0!important;padding:0!important;box-sizing:border-box!important}',
      '#mmx-super-pins[data-mmx-dragging],#mmx-super-pins[data-mmx-dragging] button{cursor:grabbing}',
      '[data-mmx-drop]{position:relative}',
      '[data-mmx-drop]::after{content:"";position:absolute;left:5px;right:5px;height:2px;border-radius:2px;background:light-dark(#1766df,#82bcff);pointer-events:none}',
      '[data-mmx-drop="before"]::after{top:0}',
      '[data-mmx-drop="after"]::after{bottom:0}',
      '#mmx-super-pins [data-mmx-super-id]:hover,[data-mmx-super-toggle]:hover,[data-session-id] button:has(span.flex-1.truncate):hover{background-color:var(--mmx-hover)}',
      '#mmx-super-pins button:focus-visible,[data-mmx-super-toggle]:focus-visible,[data-mmx-pinned-collapse]:focus-visible,[data-session-id] button:has(span.flex-1.truncate):focus-visible{outline:2px solid var(--mmx-active-bar);outline-offset:-2px}',
      '#mmx-super-pins .mmx-super-active{background:var(--mmx-active-bg);box-shadow:inset 3px 0 var(--mmx-active-bar);color:var(--mmx-ink)}',
      '#mmx-super-pins .mmx-super-active:hover{background:var(--mmx-active-bg-hover)}',
      '[data-mmx-super-id]{position:relative}',
      '[data-mmx-super-id]::before{content:"";position:absolute;left:5px;height:6px;width:6px;border-radius:6px;background:var(--super-color,transparent);pointer-events:none}',
      '.mmx-super-running{--super-color:var(--mmx-run)}.mmx-super-waiting{--super-color:var(--mmx-wait)}',
      '.mmx-super-running::before,.mmx-super-waiting::before{height:22px;width:4px}',
      '.mmx-super-error{--super-color:var(--mmx-error)}.mmx-super-paused{--super-color:var(--mmx-paused)}.mmx-super-done{--super-color:var(--mmx-done)}',
      '[data-mmx-super-toggle],#mmx-super-pins [data-mmx-super-toggle]{display:grid;place-items:center;flex:none;width:28px;padding:0;color:light-dark(#4676b6,#94bdf5)}',
      '#mmx-super-pins [data-mmx-super-toggle]{position:absolute;right:0;top:0;opacity:0;pointer-events:none}',
      '#mmx-super-pins [data-mmx-super-toggle]:focus-visible,#mmx-super-pins [data-mmx-super-fallback]:hover [data-mmx-super-toggle],#mmx-super-pins [data-mmx-super-fallback]:focus-within [data-mmx-super-toggle]{position:static;opacity:1;pointer-events:auto;display:flex;align-items:center;width:auto;padding:0 8px;font-size:12px;white-space:nowrap}',
      '[data-pinned-section] [data-mmx-super-toggle]{position:absolute;left:7px;top:0;z-index:2;opacity:0;pointer-events:none}',
      '[data-pinned-section] :is(:hover,:focus-within)>[data-mmx-super-toggle]{opacity:1;pointer-events:auto}',
      '[data-pinned-section] :is(:hover,:focus-within):has(>[data-mmx-super-toggle])>button:not([data-mmx-super-toggle]){padding-left:36px}',
      activeColors('', activeText),
      activeColors(':hover', hoverText),
      '[data-session-id]:has(>[data-mmx-dot][data-mmx-bucket="running"]){background-color:var(--mmx-run-bg);--mmx-title:var(--mmx-run-text)}',
      '[data-session-id]:has(>[data-mmx-dot][data-mmx-bucket="waiting"]){background-color:var(--mmx-wait-bg);--mmx-title:var(--mmx-wait-text)}',
      '[data-session-id]:has(>[data-mmx-dot][data-mmx-bucket="running"]) ' + selectedButton + '{background-color:var(--mmx-run-bg)!important;--mmx-title:var(--mmx-run-text);color:var(--mmx-run-text)}',
      '[data-session-id]:has(>[data-mmx-dot][data-mmx-bucket="running"]) :is(' + statusButton + '):hover,' +
      '[data-session-id]:has(>[data-mmx-dot][data-mmx-bucket="running"]) ' + selectedButton + ':hover{background-color:var(--mmx-run-bg)!important;--mmx-title:var(--mmx-run-text);color:var(--mmx-run-text)}',
      '[data-session-id]:has(>[data-mmx-dot][data-mmx-bucket="waiting"]) ' + selectedButton + '{background-color:var(--mmx-wait-bg)!important;--mmx-title:var(--mmx-wait-text);color:var(--mmx-wait-text)}',
      '[data-session-id]:has(>[data-mmx-dot][data-mmx-bucket="waiting"]) :is(' + statusButton + '):hover,' +
      '[data-session-id]:has(>[data-mmx-dot][data-mmx-bucket="waiting"]) ' + selectedButton + ':hover{background-color:var(--mmx-wait-bg)!important;--mmx-title:var(--mmx-wait-text);color:var(--mmx-wait-text)}',
      '#mmx-super-pins [data-mmx-super-id].mmx-super-running{background-color:var(--mmx-run-bg);color:var(--mmx-run-text)}',
      '#mmx-super-pins [data-mmx-super-id].mmx-super-waiting{background-color:var(--mmx-wait-bg);color:var(--mmx-wait-text)}',
      '[data-session-id]:has(>[data-mmx-dot]:is([data-mmx-bucket="running"],[data-mmx-bucket="waiting"])) ' + selectedButton + ',#mmx-super-pins .mmx-super-active:is(.mmx-super-running,.mmx-super-waiting){box-shadow:inset 0 0 0 2px var(--mmx-active-status-ring)}',
      '[data-session-id]:has(>[data-mmx-dot]:is([data-mmx-bucket="running"],[data-mmx-bucket="waiting"])) button.mavis-sidebar-item>div.min-w-0.flex-1.transition-all{color:var(--mmx-title)!important}',
      // Put the super-pin icon on its title button so the row keeps its drop indicator.
      '[data-session-id]:has(>[data-mmx-dot]:is([data-mmx-bucket="running"],[data-mmx-bucket="waiting"])) :is([data-shortcut-session-target],' + statusButton + '),#mmx-super-pins :is(.mmx-super-running,.mmx-super-waiting)>button:first-child{padding-right:26px}',
      '[data-session-id]:has(>[data-mmx-dot]:is([data-mmx-bucket="running"],[data-mmx-bucket="waiting"]))>.absolute[class*="right-"]{margin-right:18px}',
      '#mmx-super-pins :is(.mmx-super-running,.mmx-super-waiting)>button:first-child{position:relative}',
      '[data-session-id]:has(>[data-mmx-dot][data-mmx-bucket="running"]):not([data-mmx-drop])::after,#mmx-super-pins .mmx-super-running>button:first-child::after{content:"▶" / "";position:absolute;right:5px;top:50%;transform:translateY(-50%);font:bold 16px/1 system-ui;color:var(--mmx-run-text);pointer-events:none}',
      '[data-session-id]:has(>[data-mmx-dot][data-mmx-bucket="waiting"]):not([data-mmx-drop])::after,#mmx-super-pins .mmx-super-waiting>button:first-child::after{content:"⚙︎" / "";position:absolute;right:5px;top:50%;transform:translateY(-50%);font:bold 17px/1 system-ui;color:var(--mmx-wait-text);pointer-events:none}',
      // Respect the host theme even when the OS prefers the opposite scheme.
      'html.light :is([data-session-id],#mmx-super-pins,[data-mmx-super-toggle],[data-mmx-pinned-collapse],#' + SUMMARY_ID + '){color-scheme:light}',
      'html.dark :is([data-session-id],#mmx-super-pins,[data-mmx-super-toggle],[data-mmx-pinned-collapse],#' + SUMMARY_ID + '){color-scheme:dark}',
      ':root{',
      '  --mmx-mist:light-dark(#eef5ff,#1c2a40);--mmx-edge:light-dark(#d1e2fa,#344968);',
      '  --mmx-heading:light-dark(#244f87,#b2d1ff);--mmx-ink:light-dark(#20334c,#e4edfa);',
      '  --mmx-hover:rgba(75,142,232,.09);',
      '  --mmx-run:light-dark(#10877e,#50c9bb);--mmx-run-text:light-dark(#052e16,#dcfce7);',
      '  --mmx-run-bg:light-dark(#86efac,#14532d);',
      '  --mmx-wait:light-dark(#b77709,#eeb44c);--mmx-wait-text:light-dark(#3b2500,#fef3c7);',
      '  --mmx-wait-bg:light-dark(#ffda4f,#644a08);',
      '  --mmx-summary-text:light-dark(#9f1239,#fda4af);',
      '  --mmx-active-status-ring:light-dark(#b91c1c,#fca5a5);',
      '  --mmx-paused:light-dark(#8262bf,#b9a0f2);--mmx-error:light-dark(#d74255,#ff8290);',
      '  --mmx-done:light-dark(#8494a9,#8799b2);',
      '  --mmx-active-bg: ' + cfg.activeBg + ';',
      '  --mmx-active-bg-hover: ' + cfg.activeBgHover + ';',
      '  --mmx-active-bar: ' + cfg.activeBar + ';',
      '}',
    ].join('\n');
    (document.head || mount).appendChild(style);
  }

  // ---------- helpers ----------
  // Rows whose INLINE position this script changed. Only these are restored,
  // so we never clobber a value the host application set itself.
  var touched = new Set();

  function bucketsOf(row) {
    // A row may carry more than one session node (pinned + grouped copies).
    return row.getAttribute('data-session-id');
  }

  // 状态点的静态中文语义（README §15.16.4 / 1003.md §14.30.4）。
  //
  // 颜色之外必须再给一句人能读的话，否则一个色盲用户、一个只看读屏的用户，
  // 或者任何一个把 CSS 关掉的调试者，看到的只是六根不同长度的小竖条。
  //
  // 这三行字【必须是】静态的，不许去拼错误原文或子任务明细：
  // snapshot() 只输出 { id: bucket }，status-db.mjs 侧的错误详情与 waiting 明细
  // 根本没有出库（1003.md §14.30.4 的三条禁语就是为这件事写的）。所以这里
  // 一律只描述"这个颜色代表哪一类状态"，一句话，不声称任何页面上拿不到的数。
  var DOT_SEMANTIC = {
    running: '正在运行',
    waiting: '有子代理在运行',
    paused: '本轮已中断或已取消',
    error: '上一轮失败或存在错误',
    done: '上一轮已完成'
  };
  var DOT_SEMANTIC_FALLBACK = '状态未标明';

  // bucket 在 apply() 里是拿到之后才 setAttribute('data-mmx-bucket') 的，
  // 所以语义标签必须由调用方一并带进来，不能在 ensureDot 内部去读属性 ——
  // 那一刻属性还没写，标签会永远停在兜底文案上。
  // 认领点只认【直接子】（A12）。
  //
  // row.querySelector('[data-mmx-dot]') 返回的是【子树里第一个】匹配项。会话行
  // 里再嵌一层会话行时，那个"第一个"是【内层行自己的点】：于是内层的点被摘掉、
  // 被刷成外层的桶，而真正缺点的外层行还是裸的。直接子查询把这条认领路径关死在
  // "自己画的那个点"上。
  // 证据边界：该【嵌套形态】是离线保守建模——离线夹具能复现，但现场是否真的出现
  // 未证明（1003.md §14.30.2 与风险表第 2 行：现场结构未证明）；【直接子形态】已由
  // 真机证据钉死（单层 div 实测 509/509 全中）。故本规则对直接子是真机结论，
  // 对嵌套子只是"不更差"的防御。
  //
  // :scope 是标准伪类（querySelector 从 Chrome 27 / Firefox 32 / Safari 7 起支持），
  // 页内代码可以直接用；它表达的是"以调用 querySelector 的那个元素为根"。
  function ensureDot(row, bucket) {
    var dot = row.querySelector(':scope > [' + MARK + ']');
    if (!dot) {
      dot = document.createElement('span');
      dot.setAttribute(MARK, '1');
      // role="img" 让这个纯装饰的 <span> 对读屏是一个可命名的对象，
      // 否则它只是一段没有语义的颜色。
      dot.setAttribute('role', 'img');
      row.appendChild(dot);
    }
    // 同一个 dot 会被复用去显示新状态（宿主重渲染只删子节点，dot 本身常常留着），
    // 所以标签跟 data-mmx-bucket 一起改，并且只在真的不同的时候写 ——
    // 无条件的 setAttribute 会让每一轮 apply 都往自己的子树上写一次。
    var label = DOT_SEMANTIC[bucket] || DOT_SEMANTIC_FALLBACK;
    if (dot.getAttribute('aria-label') !== label) {
      dot.setAttribute('aria-label', label);
      dot.setAttribute('title', label);
    }
    return dot;
  }

  // ---------- 行级悬停提示（F4b，2026-10-09）----------
  //
  // 状态语义挂在【整行】的 title 上，不再挂在 dot 上。理由见样式段：dot 只有
  // 4~8px 宽，是个鼠标停不进去的热区，而整行是宿主 button 铺满行宽，悬停提示
  // 只有挂在整行上才真的弹得出来。
  //
  // 取证（2026-10-09 真机 CDP，app://./archon，Runtime.evaluate 只读）：
  // 614 个 [data-session-id] 里 rowsWithTitle = 0，抽查 10 行 hasAttribute('title')
  // 全为 false。也就是【宿主自己从不给会话行写 title】。
  //
  // 但"当前没有"不等于"将来也不会有"，所以下面仍然按差值写，并且只碰两种值：
  // 根本没有 title 的，和我们自己写进去的那种。文案常量恰好就是"我们自己写过
  // 的值"的全集，所以判据是封闭的，不依赖任何外部名单：
  //   * 行上没有 title            -> 直接写
  //   * 行上的 title 等于我们要写的  -> 不写（值没变就别碰子树）
  //   * 行上的 title 是空串         -> 当成没有，写
  //   * 行上的 title 属于 DOT_SEMANTIC 值集 / 兜底文案 -> 是我们的旧值，覆盖
  //   * 行上别的任何 title          -> 【宿主的】，一个字都不动
  // 最后一条是"绝不覆盖宿主自己的提示"这条保证的落点：宿主哪天给会话行加了
  // 自己的 title（会话名摘要之类），我们让位，而不是把它改写成状态文案。
  function isOurTitle(v) {
    if (v === null || v === undefined) return false;
    if (v === '') return true;
    for (var k in DOT_SEMANTIC) {
      if (DOT_SEMANTIC[k] === v) return true;
    }
    return v === DOT_SEMANTIC_FALLBACK;
  }

  // label === null 表示"这一行现在没有状态桶了"，此时只在残留确实是我们的时
  // 候摘掉；宿主自己的 title 同样一个字都不动。
  function applyRowTitle(row, label) {
    var cur = row.getAttribute('title');
    if (label === null) {
      if (isOurTitle(cur)) row.removeAttribute('title');
      return;
    }
    if (cur === label) return;
    if (cur !== null && !isOurTitle(cur)) return;
    row.setAttribute('title', label);
  }

  // ---------------------------------------------------------------------
  // Running summary bar.
  //
  // Keep the bar outside the pinned section and its animated collapse grid.
  //
  // Rows can be re-rendered at any time, so the node is re-found by id on
  // every pass instead of being cached.
  // ---------------------------------------------------------------------
  var navLabels = ['轻应用', '插件·技能', '定时', '资料空间', '网站', '远程'];
  var navHidden = new Set();
  var navExpanded = false;
  var navToggle;
  var navAnchor;
  var navGroup;

  function findSidebarNav(root) {
    var boundary = 'nav,[role="navigation"],aside,.mavis-sidebar,.mavis-sidebar-card,[data-testid="sidebar-content"]';
    var newTaskLabel = /^新建任务(?:(?:(?:Ctrl|Cmd|Alt|Shift|⌘|⇧|⌥)\+?)+[A-Za-z0-9])?$/i;
    var excluded = '[data-session-id],[data-shortcut-session-target],[data-pinned-section],#mmx-super-pins,main,[role="main"],[role="menu"],[role="dialog"],[role="listbox"]';
    var entries = Array.from(root.querySelectorAll('button,[role="button"]')).filter(function (entry) {
      return entry !== navToggle && !entry.closest(excluded);
    });
    var labels = entries.map(function (entry) { return entry.textContent.replace(/\s+/g, '').replace(/[·・•]/g, '·'); });
    for (var i = 0; i < entries.length; i++) {
      if (!newTaskLabel.test(labels[i])) continue;
      var scope = entries[i].closest(boundary);
      if (!scope) continue;
      var group = entries[i].parentElement;
      var bunny = null;
      var targets = [];
      for (var j = i + 1; j < entries.length; j++) {
        var entry = entries[j];
        var label = labels[j];
        if (entry.closest(boundary) !== scope) continue;
        if (/^(本地|云端)$/.test(label) || newTaskLabel.test(label)) break;
        if (!bunny) {
          if (/^Bunny(?:Beta)?(?:[0-9]+\+?)?$/i.test(label)) bunny = entry;
          else if (navLabels.includes(label)) break;
          continue;
        }
        if (label === navLabels[targets.length]) targets.push(entry);
        else if (navLabels.includes(label)) break;
        if (targets.length === navLabels.length) break;
      }
      if (targets.length !== navLabels.length) continue;
      while (group && group !== mount && !group.contains(targets[targets.length - 1])) group = group.parentElement;
      if (group && group !== mount && (scope || !group.querySelector('main,[role="main"]'))) {
        return { group: group, bunny: bunny, targets: targets };
      }
    }
    return null;
  }

  function syncSidebarNav() {
    var nav = (navGroup && navGroup.isConnected && findSidebarNav(navGroup)) || findSidebarNav(mount);
    navGroup = nav && nav.group;
    var anchor = nav && nav.bunny.parentElement;
    if (!anchor || anchor === mount || anchor === navGroup || anchor.contains(navGroup) ||
        anchor.querySelector('[data-session-id],[data-pinned-section],main,[role="main"]') ||
        anchor.children.length - (navToggle && navToggle.parentElement === anchor ? 1 : 0) > 4) anchor = null;
    var nextHidden = new Set();
    if (anchor && !navExpanded) nav.targets.forEach(function (entry) {
      var row = entry;
      while (row.parentElement !== navGroup && row.parentElement.children.length === 1 &&
          row.parentElement.textContent === row.textContent) row = row.parentElement;
      nextHidden.add(row);
    });
    navHidden.forEach(function (row) { if (!nextHidden.has(row)) row.removeAttribute('data-mmx-nav-hidden'); });
    nextHidden.forEach(function (row) { if (!row.hasAttribute('data-mmx-nav-hidden')) row.setAttribute('data-mmx-nav-hidden', '1'); });
    navHidden = nextHidden;
    if (navAnchor !== anchor) {
      if (navAnchor) navAnchor.removeAttribute('data-mmx-nav-anchor');
      if (anchor) anchor.setAttribute('data-mmx-nav-anchor', '1');
      navAnchor = anchor;
    }
    if (!anchor) {
      if (navToggle) navToggle.remove();
      return;
    }
    if (!navToggle) {
      navToggle = document.createElement('button');
      navToggle.type = 'button';
      navToggle.setAttribute('data-mmx-nav-toggle', '1');
      navToggle.addEventListener('click', function (event) {
        event.stopPropagation();
        if (disposed) return;
        navExpanded = !navExpanded;
        syncSidebarNav();
      });
    }
    if (navToggle.parentElement !== anchor || navToggle.nextSibling) anchor.appendChild(navToggle);
    if (navToggle.getAttribute('aria-expanded') !== String(navExpanded)) {
      var label = navExpanded ? '收起侧栏入口' : '展开侧栏入口';
      navToggle.setAttribute('aria-expanded', String(navExpanded));
      navToggle.setAttribute('aria-label', label);
      navToggle.setAttribute('title', label);
    }
  }

  function ensureSummary() {
    var sec = document.querySelector('[data-pinned-section]');
    var bar = document.getElementById(SUMMARY_ID);
    var panel = document.getElementById('mmx-super-pins');
    var anchor = panel && (!sec || panel.parentElement === sec.parentElement) ? panel : sec;
    if (!anchor || !anchor.parentElement) {
      if (bar) bar.remove();
      return null;
    }
    if (bar) {
      if (bar.nextSibling !== anchor) anchor.parentElement.insertBefore(bar, anchor);
      return bar;
    }
    bar = document.createElement('div');
    bar.id = SUMMARY_ID;
    // 图例只用属性，不占用汇总条的可见空间。
    // role="group" 不是装饰：一个没有 role 的裸 <div> 上的 aria-label 多数读屏
    // 直接忽略，写上去等于没写。group 只影响可及性树，不参与布局。
    bar.setAttribute('role', 'group');
    bar.setAttribute('title', '状态图例：绿色=正在运行，黄色=有子代理在运行，'
      + '紫=本轮已中断或已取消，红=上一轮失败或存在错误，灰=上一轮已完成（需开启）。'
      + '子代理按本地运行总数统计。其余数字按侧栏会话计，同一个会话出现在列表、置顶或超级置顶中也只计一次。');
    bar.setAttribute('aria-label', '会话状态汇总。状态图例：绿色正在运行，'
      + '黄色有子代理在运行，紫色本轮已中断或已取消，红色上一轮失败或存在错误，'
      + '灰色上一轮已完成。子代理按本地运行总数统计。其余数字按侧栏会话去重，包含普通置顶和超级置顶。');
    // No innerHTML: the selftest bans destructive DOM writes, and assigning
    // innerHTML to a node inside a React-owned tree is exactly the kind of
    // thing that gets silently reverted on the next render.
    var pip = document.createElement('i');
    var label = document.createElement('span');
    var num = document.createElement('b');
    num.textContent = '0';
    label.appendChild(num);
    label.appendChild(document.createTextNode(' 个运行中'));
    // Hide the waiting segment when there is no waiting session.
    var wait = document.createElement('span');
    wait.setAttribute('data-mmx-wait', '1');
    var waitNum = document.createElement('b');
    waitNum.textContent = '0';
    wait.appendChild(waitNum);
    wait.appendChild(document.createTextNode(' 个在等子任务'));
    wait.style.display = 'none';
    bar.appendChild(pip);
    bar.appendChild(label);
    var agents = document.createElement('span');
    agents.setAttribute('data-mmx-subagents', '1');
    agents.appendChild(document.createTextNode('子代理 '));
    agents.appendChild(document.createElement('b'));
    bar.appendChild(agents);
    bar.appendChild(wait);
    anchor.parentElement.insertBefore(bar, anchor);
    return bar;
  }

  function updateSummary(runningOnScreen, waitingOnScreen, runningSubagents) {
    var bar = ensureSummary();
    if (!bar) return;
    // On-screen session counts already merge local and cloud rows. The daemon
    // supplies the independent local subagent total, including collapsed rows.
    var n = runningOnScreen || 0;
    var w = waitingOnScreen || 0;
    var count = runningSubagents || 0;
    var agents = bar.querySelector('[data-mmx-subagents]').querySelector('b');
    if (agents.textContent !== String(count)) agents.textContent = String(count);
    var b = bar.querySelector('b');
    if (b && b.textContent !== String(n)) b.textContent = String(n);
    // Only touch the waiting segment when its value actually changed, and keep
    // it out of the layout entirely when zero so a single running session does
    // not drag a stray "0 个在等子任务" along the sidebar.
    var seg = bar.querySelector('[data-mmx-wait]');
    if (seg) {
      var wb = seg.querySelector('b');
      if (wb && wb.textContent !== String(w)) wb.textContent = String(w);
      var want = w === 0 ? 'none' : '';
      if (seg.style.display !== want) seg.style.display = want;
    }
    var empty = n === 0 && w === 0 && count === 0 ? '1' : '0';
    if (bar.getAttribute('data-mmx-empty') !== empty) bar.setAttribute('data-mmx-empty', empty);
  }

  // A13: daemon 掉线的过期标注。
  //
  // daemon 每 intervalMs 调一次 refresh。它死了、或者 evaluateWithRetry 一直
  // 失败时，页面【什么都不会变】：点还是青绿的、数字还是对的，只是它们已经过期
  // 了，用户分不出"这一分钟没有会话在跑"和"我已经三分钟没收到信号了"。
  //
  // 只【标注】，绝不删点、绝不改色、绝不撤回任何宿主 DOM：过期的点仍然是宿主
  // 最后一次告诉我们的样子，只是旁边多一句"这是 N 秒前的"。刷新一恢复，后缀
  // 自动摘掉。
  //
  // 后缀使用文本节点，保留现有计数元素。
  // aria-label 用一句可识别的标记恢复：把标记句之后的部分切掉就回到原始那句，
  // 于是条被宿主重建（ensureSummary 重新建一个）之后也不需要额外的记忆。
  //
  // 三个常量都留在这一段里，是为了让离线套件把 ensureSummary/updateSummary
  // 这一段单独切出去编译时，本函数仍然是自洽的（它只依赖 ensureSummary 和
  // document）。真正的时间状态由 apply() 算好 age 传进来，本函数不读时钟。
  var STALE_AFTER_MS = 15000;
  var STALE_NOTE_MARK = '。数据可能过期';
  var staleNote = null;
  function updateStaleNote(ageMs) {
    var bar = ensureSummary();
    if (!bar) return '';
    // 宿主随时可能重建这条 bar（section 的 children 是各自重挂的）。文本节点
    // 跨不过重建，所以先确认它还挂在【这一条】上，不是就当它没了。
    if (staleNote && staleNote.parentElement !== bar) staleNote = null;
    var age = Number(ageMs);
    if (!isFinite(age) || age < 0) age = 0;
    var aria = String(bar.getAttribute('aria-label') || '');
    var cut = aria.indexOf(STALE_NOTE_MARK);
    if (cut >= 0) aria = aria.slice(0, cut);
    if (age <= STALE_AFTER_MS) {
      if (staleNote) { staleNote.remove(); staleNote = null; }
      if (cut >= 0) bar.setAttribute('aria-label', aria);
      return '';
    }
    var secs = Math.floor(age / 1000);
    var text = ' · 信号 ' + secs + 's 未更新';
    if (!staleNote) {
      staleNote = document.createTextNode(text);
      bar.appendChild(staleNote);
    } else if (staleNote.data !== text) {
      staleNote.data = text;
    }
    var want = aria + STALE_NOTE_MARK + '：以上数字来自 ' + secs + ' 秒前的一次刷新。';
    if (String(bar.getAttribute('aria-label') || '') !== want) bar.setAttribute('aria-label', want);
    return text;
  }

  // ---------------------------------------------------------------------
  // Hoist running rows.
  //
  // Requirement (measured from the user): it is enough to move a row once,
  // when it STARTS running. Not to keep re-sorting every pass. So this is
  // event-shaped, not state-shaped: we hash which wrappers currently hold a
  // running row, and do nothing at all while that hash is unchanged.
  //
  // Two safety properties, both learned the hard way on 2026-10-02:
  //  1. We move nodes with insertBefore. An earlier version instead forced
  //     display:flex onto the container and used CSS order. That is far more
  //     invasive -- it relayouts the host's whole subtree -- and a loose
  //     container test marked 87 elements instead of 1, which pinned a core
  //     in a reflow loop and froze the page. No host layout is touched now.
  //  2. A hard ceiling on how many containers we will act on. If the
  //     container test ever goes wrong again, we refuse to touch anything
  //     instead of wrecking the page.
  // ---------------------------------------------------------------------
  // Two independent ceilings, because they guard different things:
  //  - ROOTS guards "did I misidentify the structure?" The sidebar really
  //    does contain many per-project sub-lists: measured 72 of them, all
  //    class "space-y-px", all outside the viewport. So a small root ceiling
  //    is not a safety feature, it is just wrong.
  //  - MOVES guards "am I about to churn the DOM?" That is the real risk, and
  //    it scales with how many nodes we relocate in one pass, not with how
  //    many lists exist.
  var REORDER_MAX_ROOTS = 128;
  // 16 -> 32. Adding the waiting bucket widened the selected set from
  // "running only" to "running + waiting", so the same ceiling is now reached
  // by roughly twice as many sessions.
  //
  // The budget is now checked BEFORE anything moves, against the exact number
  // of insertBefore calls the pass would need (countMoves below simulates the
  // back-to-front loop on a COPY of the child list). Over the ceiling means the
  // whole pass does nothing and says so, instead of the old behaviour of
  // checking inside the loop: that one returned mid-pass and left the list
  // genuinely scrambled. Measured 2026-10-02 at 18 selected rows: moved=16,
  // aborted='move-budget-exhausted', order wrong. Those numbers are a record of
  // that ONE capture under the OLD ceiling of 16 -- 18 needed, 16 had been done
  // when the loop bailed. They are not a live bound: the ceiling has been 32
  // since, and a 18-move pass trips nothing. Nothing partial, nothing
  // half-reordered, and planned= reports what the pass would have needed so a
  // ceiling trip is diagnosable from the daemon log.
  var REORDER_MAX_MOVES = 32;

  // ---- pinned section is not ours to reorder (D1) ----
  // The pinned list is rendered from the host's own ordered array and from
  // nothing else. Read out of app.asar on 2026-10-03 (raw asar offsets):
  //   @316732355  es = r.map(e => 'pinned:' + e.type + ':' + e.id)
  //   @316732900  ec = r.length > 6; ed = ec && !eo ? r.slice(0,6) : r
  //   @316733013  return jsx('div', {'data-pinned-section': true, children:[
  //                <section header>, <div ref={dropzone}>{rows...}{moreBtn}</div>]})
  // The rows come from r.slice(0,6), i.e. straight from the pinned order, and
  // that order is the persisted 'pinned-items-order' preference. Moving those
  // rows ourselves is a second writer for one order: two writers on one truth
  // is a conflict whether or not it happens to be visible on any given frame.
  //
  // So the pinned list is excluded from findListRoots/applyReorder entirely,
  // and per-project sub-lists keep hoisting exactly as before. The user's way
  // to move a pinned session is the "pin to top" menu item, which writes the
  // array itself.
  //
  // Three anchors, because "the pinned zone" is spelled differently depending
  // on where you look, and a missed one would put us back in the conflict:
  //   1. data-pinned-section  -- a real DOM attribute, on the section wrapper
  //      that contains the pinned list. Primary, and the one that holds today.
  //   2. data-sidebar-drop-id -- real, but on this build it only carries
  //      'recent-sessions' / 'projects' / 'agents' / 'project:<key>'
  //      (@316890043, @316978913). Checked for pinned values only, so the
  //      recent-sessions list keeps hoisting.
  //   3. the dnd-kit droppable id 'pinned-drop-zone' (@316721968) is JS-only on
  //      this build -- the element gets a ref, not the attribute. Checked
  //      anyway, so a build that does render it is excluded too.
  function pinnedZoneOf(node) {
    // Walks to the document root rather than to a fixed depth. A fixed depth
    // is a guess: it only has to be one wrapper too shallow for a row inside
    // the pinned section to stop being recognised as pinned, and the failure
    // mode of that is the worst one available -- we would start reordering the
    // pinned list again. A DOM walk terminates at the document, so the bound
    // here is a backstop rather than the mechanism, and running into it is
    // treated as "maybe pinned" (see below) instead of "not pinned".
    var n = node;
    for (var d = 0; n; d++) {
      // Ran out of depth before reaching the document root. We cannot prove
      // this is not the pinned list, so it is treated as pinned and left
      // alone. A missed hoist is visible and harmless; an unpinned-looking
      // pinned list that we reorder is the conflict this exclusion exists to
      // prevent. Walking all the way to the root is NOT this case: that is the
      // normal end of the loop and returns null below.
      if (d >= 64) return node;
      if (n.hasAttribute && (n.hasAttribute('data-pinned-section') ||
          n.hasAttribute('data-pinned-drop-zone'))) return n;
      var v = n.getAttribute ? n.getAttribute('data-sidebar-drop-id') : null;
      if (v && (v === 'pinned-drop-zone' || v.indexOf('pinned:') === 0)) return n;
      n = n.parentElement;
    }
    return null;
  }

  function findListRoots() {
    var rows = document.querySelectorAll('[data-session-id]');
    var roots = [];
    var pinnedSeen = [];
    for (var i = 0; i < rows.length; i++) {
      var n = rows[i].parentElement;
      for (var d = 0; n && d < 6; d++) {
        var kids = n.children.length;
        if (kids > 3) {
          var withRow = 0;
          for (var k = 0; k < kids; k++) {
            var c = n.children[k];
            if (c.hasAttribute && c.hasAttribute('data-session-id')) withRow++;
            else if (c.querySelector && c.querySelector('[data-session-id]')) withRow++;
          }
          // Tolerance, not equality: a list may hold one non-row child (the
          // pinned list's own 'more' button measured kids=7 / withRow=6, a
          // project sub-list's 'more' button is the same shape). Strict
          // equality silently skipped the pinned list and left only the
          // per-project sub-lists matching, which is exactly the shape of the
          // bug this tolerance was added for.
          if (withRow >= kids - 1) {
            // Identified as a list, but the pinned one is the host's to order.
            if (pinnedZoneOf(n)) {
              if (pinnedSeen.indexOf(n) < 0) pinnedSeen.push(n);
            } else if (roots.indexOf(n) < 0) {
              roots.push(n);
            }
            break;
          }
        }
        n = n.parentElement;
      }
    }
    return { roots: roots, pinnedSkipped: pinnedSeen.length };
  }

  // True when the live child list already IS the order the pass would produce.
  // This is the whole of change detection now (D2).
  //
  // The old key was built from Array.prototype.indexOf.call(root.children, w),
  // i.e. from the wrapper's own child INDEX, and it was compared against a
  // cached value from the previous pass. Two deterministic failures follow:
  // a real move changes those indexes, so the key could never match again and
  // every pass after a move did a second, pointless pass; and once the host
  // re-rendered the list back to its own order, the key still matched, so the
  // reset was never noticed and the list stayed wrong. Comparing the live
  // children against the ideal sequence instead has neither problem: equal
  // means zero insertBefore, different means fix it now, and there is no state
  // to go stale between passes.
  //
  // CONVERGENCE. Roots are independent and each is planned against the DOM as
  // of the planning loop, so one pass normally finishes every root at once. A
  // root NESTED inside another is the exception: a list whose subtree holds
  // rows is itself a candidate, and hoisting inside it changes what the outer
  // pass reads on the next tick. Measured on the nested fixture in
  // test-reorder-pinned.mjs (D2.5): two passes that move, the third confirms
  // with moved=0. So the worst case is two daemon intervals of lag and never
  // a stuck state -- and that is only possible because nothing is cached: a
  // key computed before a move would decide on the next tick that the list it
  // had just changed was fine. Every intermediate state is a correct partial
  // hoist rather than a scramble, since the move loop is back-to-front and each
  // ideal is derived from that root's own live children.
  function sameOrder(kids, ideal) {
    if (kids.length !== ideal.length) return false;
    for (var i = 0; i < kids.length; i++) if (kids[i] !== ideal[i]) return false;
    return true;
  }

  // Exact number of insertBefore calls the back-to-front loop needs, computed
  // on a private copy of the child list. Nothing in the live DOM is touched,
  // which is what lets the budget reject a pass before it starts.
  function countMoves(kids, selected) {
    var sim = Array.prototype.slice.call(kids);
    var n = 0;
    for (var i = selected.length - 1; i >= 0; i--) {
      if (sim[0] === selected[i]) continue;
      var at = sim.indexOf(selected[i]);
      // Not a child any more (host re-rendered between the two loops): refuse
      // to guess a number, and let the ceiling stop the pass.
      if (at < 0) return REORDER_MAX_MOVES + 1;
      sim.splice(at, 1);
      sim.unshift(selected[i]);
      n++;
    }
    return n;
  }

  function applyReorder() {
    if (!cfg.reorder) return { moved: 0, roots: 0, skipped: 'disabled' };
    var found = findListRoots();
    var roots = found.roots;
    if (roots.length > REORDER_MAX_ROOTS) {
      return { moved: 0, roots: roots.length, pinnedSkipped: found.pinnedSkipped, aborted: 'too-many-roots' };
    }

    var plans = [];
    var planned = 0;
    var alreadyOk = 0;
    for (var r = 0; r < roots.length; r++) {
      var root = roots[r];
      var kids = root.children;
      // Running rows first, then waiting rows; each group keeps its own
      // original relative order, because the move loop below runs
      // back-to-front. Concatenating the two groups in that order is what
      // produces [all running][all waiting] at the head in a single pass.
      var runW = [];
      var waitW = [];
      var rest = [];
      for (var k = 0; k < kids.length; k++) {
        var w = kids[k];
        // :scope > : the row that belongs to THIS wrapper is its DIRECT child.
        // Descendant search would reach a session row NESTED inside that row and
        // answer with it, so a wrapper whose own session is idle but which holds
        // a nested RUNNING session would be hoisted as a whole -- the parent
        // moves for a state that is not its own. Same rule, same reason as
        // ensureDot above; the two buckets below ask about the dot of that direct
        // child only, for the same reason.
        var row = w.querySelector && w.querySelector(':scope > [data-session-id]');
        if (!row) { rest.push(w); continue; }
        if (row.querySelector(':scope > [' + MARK + '][data-mmx-bucket="running"]')) {
          runW.push(w);
        } else if (row.querySelector(':scope > [' + MARK + '][data-mmx-bucket="waiting"]')) {
          waitW.push(w);
        } else {
          rest.push(w);
        }
      }
      var selected = runW.concat(waitW);
      if (!selected.length) continue;
      // The ideal order is exactly what the move loop produces: every selected
      // wrapper at the head in [running..., waiting...] order, everything else
      // -- row or not, including a 'more' button -- behind them in its own
      // original relative order.
      var ideal = selected.concat(rest);
      if (sameOrder(kids, ideal)) { alreadyOk++; continue; }
      planned += countMoves(kids, selected);
      plans.push({ root: root, wrappers: selected });
    }

    // All-or-nothing budget (D3): over the ceiling, this pass moves nothing.
    if (planned > REORDER_MAX_MOVES) {
      return {
        moved: 0, roots: roots.length, runningLists: plans.length, alreadyOk: alreadyOk,
        planned: planned, pinnedSkipped: found.pinnedSkipped, aborted: 'move-budget-exhausted',
      };
    }

    var moved = 0;
    for (var p = 0; p < plans.length; p++) {
      var root = plans[p].root;
      var ws = plans[p].wrappers;
      // Back to front, so the original relative order of several running rows
      // is preserved once they are all at the head.
      for (var i = ws.length - 1; i >= 0; i--) {
        var w = ws[i];
        if (root.firstElementChild === w) continue;
        root.insertBefore(w, root.firstElementChild);
        moved++;
      }
    }
    return {
      moved: moved, roots: roots.length, runningLists: plans.length, alreadyOk: alreadyOk,
      planned: planned, pinnedSkipped: found.pinnedSkipped, unchanged: moved === 0,
    };
  }

  // ---- cloud session accumulator -----------------------------------------
  // The sidebar has a Local / Cloud switch. In the CLOUD view the
  // data-session-id values are bare digits (measured 2026-10-02:
  // 447993841729699) and do not exist in local_runtime_sessions, so
  // cfg.status has no entry for them and no dot was ever painted there.
  //
  // Source of truth is the host's own event bus store,
  // window.__MAVIS_EVENT_BUS_STORE__ (zustand; getState() exposes events,
  // unreadCount, panelOpen, connections, connected, reconnectGeneration).
  //
  // CRITICAL: getState().events is a ROLLING window capped at 200 entries
  // (measured: 200 = 11 cloud + 189 local). Reading that array once at
  // mount is useless, because a cloud session that started minutes ago is
  // already evicted and we would never learn about it. So we SUBSCRIBE and
  // accumulate into a Map we own. The Map only holds ids we still believe
  // are active, which is why losing old window entries cannot lose state.
  //
  // Degradation is silent and total: an older host build or a sandboxed
  // renderer simply has no store, and then this whole section contributes
  // nothing while the local path keeps working untouched.
  var CLOUD_STORE = '__MAVIS_EVENT_BUS_STORE__';
  // Leak guard, same spirit as the reorder ceilings below. The Map only grows
  // on session.start and only shrinks on finish/abort, so a dropped terminal
  // event would leave one entry behind forever. Cap it and drop the oldest
  // insertions first; 64 is far above the concurrent cloud sessions the user
  // can plausibly have open.
  //
  // Above 64 CONCURRENT cloud sessions that ceiling really does drop a live
  // session, which then stops getting a dot until its next event. That is an
  // honest consequence of the cap, so every drop is counted rather than
  // swallowed: a silent drop would only ever surface as "some row lost its
  // dot", which is unsearchable. Read cloudEvicted through api.cloudState()
  // and apply()'s stats.
  var CLOUD_MAX_TRACKED = 64;
  var cloudEvicted = 0;
  var cloudState = new Map();
  var unsubCloud = null;

  // Cloud has exactly four states (source enum Idle:0 Started:1 Error:2
  // Abort:3) and no paused and no waiting-on-a-child concept, so it maps
  // onto buckets the local side ALREADY has. It deliberately introduces no
  // new bucket:
  //   session.start        -> running (teal bar, same shape as local)
  //   session.error        -> error   (red)
  //   session.finish/abort -> removed from the Map, i.e. NO dot. Local does
  //     the same for aborted: it only paints paused under includeAborted
  //     (--show-aborted), which the daemon does not set by default. A dotted
  //     finished cloud row would be a state the local path cannot produce.
  //   anything else        -> ignored (created / title_updated /
  //     pinned_updated carry no status meaning)
  function cloudBucketFor(type) {
    if (type === 'session.start') return 'running';
    if (type === 'session.error') return 'error';
    if (type === 'session.finish' || type === 'session.abort') return null;
    return undefined;
  }

  function onCloudEvent(e) {
    if (disposed) return;
    try {
      if (!e || e.conversationSource !== 'cloud') return;
      var raw = e.payload && e.payload.sessionId;
      if (raw === null || raw === undefined) return;
      var id = String(raw);
      // Digits only. This doubles as the local/cloud key-space guard, so a
      // local id could never be mistaken for a cloud one here.
      if (!/^[0-9]+$/.test(id)) return;
      var b = cloudBucketFor(e.type);
      if (b === undefined) return;
      if (b === null) {
        cloudState.delete(id);
        return;
      }
      cloudState.set(id, b);
      while (cloudState.size > CLOUD_MAX_TRACKED) {
        cloudState.delete(cloudState.keys().next().value);
        cloudEvicted++;
      }
    } catch (err) { /* never break the host app */ }
  }

  // Tolerates both shapes: an array of events, or a whole store state whose
  // .events holds them.
  //
  // The second form is the one that actually fires. zustand subscribe() calls
  // its listener with (state, prevState), NOT with an individual event, so
  // subscribing onCloudEvent directly would hand it the state object, fail the
  // conversationSource test, and accumulate nothing at all. This is the entry
  // point that must be passed to subscribe().
  function ingestCloudState(state) {
    if (!state) return 0;
    var list = null;
    if (Object.prototype.toString.call(state) === '[object Array]') list = state;
    else if (state.events) list = state.events;
    if (!list || typeof list.length !== 'number') return 0;
    // OLDEST FIRST -- the replay has to run BACKWARDS on purpose.
    //
    // The host store PREPENDS. Measured 2026-10-02 from the store factory
    // inside the real app.asar, addEvent is:
    //   events: [{ ...t, conversationSource: s }, ...prev.events].slice(0, 200)
    // so index 0 is the NEWEST event and the tail is the oldest.
    //
    // Replaying that array forwards applies the OLDEST event LAST. For one
    // session that means its session.start (old, sitting in the tail) runs
    // after its own session.finish (new, at the head) and writes the row back
    // as running. Real symptom: a cloud session that has already finished
    // keeps a teal running bar and stays counted in the summary bar's
    // "运行中" total until roughly 198 later local events push the stale
    // start out of the 200-entry window. Same shape for start -> error: the
    // stale start downgrades a red row back to teal.
    //
    // Reverse order makes the accumulator replay in real chronological order,
    // so last-writer-wins is the host's actual newest event.
    for (var i = list.length - 1; i >= 0; i--) onCloudEvent(list[i]);
    return list.length;
  }

  function subscribeCloud() {
    try {
      var store = window[CLOUD_STORE];
      if (!store || typeof store.subscribe !== 'function') {
        return { subscribed: false, tracked: 0, reason: 'no-event-bus-store' };
      }
      // Replay the window that is still alive at mount so a bootstrap right
      // after a page reload does not report "nothing running" for one pass.
      // This is a bonus, not the mechanism: the subscription below is what
      // makes the Map survive the window rolling.
      if (typeof store.getState === 'function') ingestCloudState(store.getState());
      // ingestCloudState, NOT onCloudEvent: see the note above. The listener
      // receives the whole store state.
      unsubCloud = store.subscribe(ingestCloudState);
      return { subscribed: true, tracked: cloudState.size, reason: '' };
    } catch (err) {
      return { subscribed: false, tracked: cloudState.size, reason: 'subscribe-threw' };
    }
  }

  function disposeCloud() {
    disposed = true;
    if (unsubCloud) {
      try { unsubCloud(); } catch (e) {}
      unsubCloud = null;
    }
    cloudState.clear();
  }

  // Super pins persist only their IDs and take titles from this renderer.
  // Removing one preserves its native pin or uses the host callback to add it.
  var superKey = 'mmxStatusSuperPinsV1';
  var superHidden = new Set(), superUnsaved = false;
  var superIds = [], superTitles = new Map(), superPanel, superPending;
  var superButtons = new Map(), superItems = new Map();
  try {
    var savedSuper = JSON.parse(localStorage.getItem(superKey) || '[]');
    if (Array.isArray(savedSuper)) superIds = Array.from(new Set(savedSuper.filter(function (id) {
      return typeof id === 'string' && id.trim() && id.length <= 256;
    })));
  } catch (e) { /* unavailable or corrupt storage */ }

  // 超级置顶的最近启动升顶：独立状态机，只改 superIds，不碰普通置顶/锁。
  var superStartSeen = Object.create(null);
  function superStartEditable(node) {
    if (!node || node.nodeType !== 1) return false;
    var tag = String(node.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (node.isContentEditable === true) return true;
    var ce = node.getAttribute && node.getAttribute('contenteditable');
    return ce === '' || ce === 'true' || ce === 'plaintext-only';
  }
  function superStartHidden(node) {
    for (var n = node; n && n.nodeType === 1; n = n.parentElement) {
      if (n.hasAttribute && (n.hasAttribute('hidden') || n.getAttribute('aria-hidden') === 'true')) return true;
      var cls = n.getAttribute && n.getAttribute('class');
      if (cls && /(^|\s)ant-dropdown-hidden(\s|$)/.test(cls)) return true;
      if (n.style && (n.style.display === 'none' || n.style.visibility === 'hidden')) return true;
    }
    return false;
  }
  function superStartEditOpen(root) {
    if (!root) return false;
    var els = root.querySelectorAll('input,textarea,select,[contenteditable]');
    for (var i = 0; i < els.length; i++) {
      if (superStartEditable(els[i]) && elementIsVisible(els[i])) return true;
    }
    return false;
  }
  function superStartMenuOpen() {
    var ul = typeof superMenu !== 'undefined' && superMenu ? superMenu.ul : null;
    if (ul && ul.isConnected && !superStartHidden(ul) && elementIsVisible(ul)) return true;
    var els = document.querySelectorAll('.ant-dropdown-menu,[role="menu"],.matrix-menu,[role="listbox"]');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (superStartHidden(el) || !elementIsVisible(el)) continue;
      if (el.querySelector('.matrix-menu-item')) return true;
    }
    return false;
  }
  function superStartPaused() {
    if (superDrag) return true;
    try {
      if (typeof superEditingActive === 'function' && superEditingActive()) return true;
      if (superPanel && superPanel.getAttribute && superPanel.getAttribute('data-mmx-super-renaming')) return true;
      if (superPanel && superPanel.isConnected && superStartEditOpen(superPanel)) return true;
      var sec = document.querySelector('[data-pinned-section]');
      if (sec && superStartEditOpen(sec)) return true;
      if (superStartMenuOpen()) return true;
    } catch (e) {}
    return false;
  }
  function superStartReliable() {
    var out = Object.create(null), dup = Object.create(null), meta = cfg.activeRunningMetadata;
    if (!Array.isArray(meta)) return out;
    for (var i = 0; i < meta.length; i++) {
      var rec = meta[i];
      if (!rec || typeof rec.id !== 'string') continue;
      if (dup[rec.id]) continue;
      if (rec.sortable !== true || typeof rec.activeRunningSinceMs !== 'number' ||
          !isFinite(rec.activeRunningSinceMs) || rec.activeRunningSinceMs < 0) continue;
      if (out[rec.id]) { delete out[rec.id]; dup[rec.id] = true; }
      else out[rec.id] = rec;
    }
    return out;
  }
  function superStartOrderTick() {
    var present = Object.create(null), seen = Object.create(null), i, id;
    for (i = 0; i < superIds.length; i++) {
      id = superIds[i];
      if (typeof id === 'string') present[id] = true;
    }
    for (id in superStartSeen) if (!present[id]) delete superStartSeen[id];
    var reliable = superStartReliable(), st = cfg.status || {}, fresh = [];
    var activeNow = Object.create(null);
    for (i = 0; i < superIds.length; i++) {
      id = superIds[i];
      if (typeof id !== 'string' || seen[id]) continue;
      seen[id] = true;
      var bucket = st[id] || (cloudState && cloudState.get(id));
      if (bucket !== 'running' && bucket !== 'waiting') { delete superStartSeen[id]; continue; }
      activeNow[id] = true;
      var prev = superStartSeen[id];
      if (!prev) prev = superStartSeen[id] = { promoted: null };
      if (bucket !== 'running') continue;
      var rec = reliable[id];
      if (!rec) continue;
      var since = rec.activeRunningSinceMs;
      if (prev.promoted === since) continue;
      fresh.push({ id: id, since: since, seq: rec.activeRunningSequence, at: i });
    }
    if (!fresh.length || superStartPaused()) return;
    fresh.sort(function (a, b) {
      if (a.since !== b.since) return b.since - a.since;
      if (typeof a.seq === 'number' && typeof b.seq === 'number' && a.seq !== b.seq) return b.seq - a.seq;
      return a.at - b.at;
    });
    var freshIds = Object.create(null), taken = Object.create(null), next = [];
    for (i = 0; i < fresh.length; i++) freshIds[fresh[i].id] = true;
    for (i = 0; i < superIds.length; i++) {
      id = superIds[i];
      if (typeof id !== 'string' || freshIds[id] || taken[id]) continue;
      taken[id] = true; next.push(id);
    }
    for (i = 0; i < fresh.length; i++) {
      var cand = fresh[i], pos = 0;
      for (var k = 0; k < next.length; k++) {
        var other = next[k], or = activeNow[other] ? reliable[other] : null;
        if (!or) continue;
        var ahead;
        if (or.activeRunningSinceMs !== cand.since) ahead = or.activeRunningSinceMs > cand.since;
        else if (typeof or.activeRunningSequence === 'number' && typeof cand.seq === 'number')
          ahead = or.activeRunningSequence >= cand.seq;
        else ahead = true;
        if (ahead) pos = k + 1;
      }
      next.splice(pos, 0, cand.id);
    }
    var changed = next.length !== superIds.length;
    if (!changed) for (i = 0; i < next.length; i++) if (next[i] !== superIds[i]) { changed = true; break; }
    if (changed) {
      superIds.length = 0;
      for (i = 0; i < next.length; i++) superIds.push(next[i]);
      try {
        localStorage.setItem(superKey, JSON.stringify(superIds));
        superUnsaved = false;
      } catch (e) { superUnsaved = true; }
    }
    for (i = 0; i < fresh.length; i++) {
      if (superStartSeen[fresh[i].id]) superStartSeen[fresh[i].id].promoted = fresh[i].since;
    }
  }

  function superTarget(row) {
    if (!row) return null;
    var main = row.querySelector('button[data-shortcut-session-target]') || row.querySelector('button.mavis-sidebar-item');
    return main && topLockOwnedBy(main, row) && !main.hasAttribute('data-pinned-no-drag') ? main : null;
  }

  function superSource(id) {
    if (!superPanel || !superPanel.isConnected) return null;
    var rows = superPanel.parentElement.querySelectorAll('[data-session-id]'), fallback;
    for (var i = 0; i < rows.length; i++) {
      if (bucketsOf(rows[i]) !== id || (cfg.scope && !rows[i].matches(cfg.scope))) continue;
      if (!superTarget(rows[i]) && !(superEdit && superEdit.row === rows[i])) continue;
      if (rows[i].closest('[data-pinned-section]')) return rows[i];
      if (!fallback) fallback = rows[i];
    }
    return fallback;
  }

  // In-place rename reuses the host's own controlled input in the pinned row
  // without moving it: moving a React-owned node can blur-commit or make
  // React's later removeChild throw. While renaming, that row loses superTarget
  // and would otherwise stop being hidden, so it is pinned as a fixed overlay
  // over its super item and the native focus/handlers stay untouched.
  var superEdit = null, superPositionHooked = false;
  function superEditingActive() { return !!superEdit; }
  function superEditingId() { return superEdit ? superEdit.id : null; }
  function superFixedOrigin(el) {
    for (var p = el.parentElement; p; p = p.parentElement) {
      var cs = typeof getComputedStyle === 'function' ? getComputedStyle(p) : null;
      if (!cs) continue;
      var fixed = (cs.transform && cs.transform !== 'none') || (cs.perspective && cs.perspective !== 'none') ||
        (cs.filter && cs.filter !== 'none') || (cs.backdropFilter && cs.backdropFilter !== 'none') ||
        (cs.contain && /paint|layout|strict|content/.test(cs.contain)) ||
        (cs.willChange && /transform|perspective|filter|contain/.test(cs.willChange));
      if (!fixed) continue;
      var pr = p.getBoundingClientRect ? p.getBoundingClientRect() : null;
      if (pr) return { x: pr.left + (p.clientLeft || 0), y: pr.top + (p.clientTop || 0) };
    }
    return { x: 0, y: 0 };
  }
  function superClipInset(el, r) {
    var top = r.top, left = r.left, bottom = r.bottom, right = r.right, clipped = false;
    for (var p = el.parentElement; p; p = p.parentElement) {
      var cs = typeof getComputedStyle === 'function' ? getComputedStyle(p) : null;
      if (!cs) continue;
      var ox = cs.overflowX || cs.overflow, oy = cs.overflowY || cs.overflow;
      if ((!ox || ox === 'visible') && (!oy || oy === 'visible')) continue;
      var pr = p.getBoundingClientRect ? p.getBoundingClientRect() : null;
      if (!pr) continue;
      var px = pr.left + (p.clientLeft || 0), py = pr.top + (p.clientTop || 0);
      if (ox && ox !== 'visible') { left = Math.max(left, px); right = Math.min(right, px + (p.clientWidth || pr.width)); clipped = true; }
      if (oy && oy !== 'visible') { top = Math.max(top, py); bottom = Math.min(bottom, py + (p.clientHeight || pr.height)); clipped = true; }
    }
    if (!clipped) return null;
    return { top: Math.max(0, top - r.top), right: Math.max(0, r.right - right),
      bottom: Math.max(0, r.bottom - bottom), left: Math.max(0, left - r.left) };
  }
  function superPositionEdit(e) {
    if (!superEdit || superEdit !== e || !e.row || !e.item || !e.item.isConnected) return;
    if (typeof e.item.getBoundingClientRect !== 'function') return;
    var r = e.item.getBoundingClientRect();
    if (!r || (!r.width && !r.height)) return;
    var origin = superFixedOrigin(e.item), s = e.row.style;
    var left = Math.round(r.left - origin.x), top = Math.round(r.top - origin.y);
    var width = Math.round(r.width), height = Math.round(r.height);
    if (s.position !== 'fixed') s.position = 'fixed';
    if (s.left !== left + 'px') s.left = left + 'px';
    if (s.top !== top + 'px') s.top = top + 'px';
    if (s.width !== width + 'px') s.width = width + 'px';
    if (s.height !== height + 'px') s.height = height + 'px';
    var clip = superClipInset(e.item, r), hidden = false, path = '';
    if (clip) {
      hidden = clip.top >= r.height || clip.bottom >= r.height || clip.left >= r.width || clip.right >= r.width;
      if (!hidden && (clip.top || clip.right || clip.bottom || clip.left)) {
        path = 'inset(' + Math.round(clip.top) + 'px ' + Math.round(clip.right) + 'px ' + Math.round(clip.bottom) + 'px ' + Math.round(clip.left) + 'px)';
      }
    }
    if (s.visibility !== (hidden ? 'hidden' : '')) s.visibility = hidden ? 'hidden' : '';
    if (s.clipPath !== path) s.clipPath = path;
    var active = document.activeElement;
    if (!e.selected) {
      e.selected = true;
      try {
        if (active !== e.input && typeof e.input.focus === 'function') e.input.focus();
        if (typeof e.input.select === 'function') e.input.select();
      } catch (err) {}
    } else if (active !== e.input && (!active || active === document.body) && typeof e.input.focus === 'function') {
      try { e.input.focus(); } catch (err) {}
    }
  }
  function superPositionCurrent() { if (superEdit) superPositionEdit(superEdit); }
  function superWatchPosition(on) {
    if (on === superPositionHooked) return;
    superPositionHooked = on;
    try {
      if (on) {
        window.addEventListener('scroll', superPositionCurrent, true);
        window.addEventListener('resize', superPositionCurrent);
      } else {
        window.removeEventListener('scroll', superPositionCurrent, true);
        window.removeEventListener('resize', superPositionCurrent);
      }
    } catch (err) {}
  }
  function superEndEdit() {
    var e = superEdit;
    if (!e) return;
    superEdit = null;
    superWatchPosition(false);
    if (e.item) e.item.removeAttribute('data-mmx-super-editing');
    if (superPanel && superPanel.getAttribute('data-mmx-super-renaming') === e.id) superPanel.removeAttribute('data-mmx-super-renaming');
    if (e.row) {
      e.row.removeAttribute('data-mmx-super-editing-row');
      var s = e.row.style;
      s.position = ''; s.left = ''; s.top = ''; s.width = ''; s.height = ''; s.visibility = ''; s.clipPath = '';
    }
  }
  function superSyncEdit(sec, ids) {
    if (superEdit && (!superEdit.row.isConnected || !sec || !sec.contains(superEdit.row) || !ids.has(superEdit.id) || superTarget(superEdit.row))) {
      superEndEdit();
    }
    if (!superEdit && sec) {
      var rows = sec.querySelectorAll('[data-session-id]'), pick = null;
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i], id = bucketsOf(row);
        if (!id || !ids.has(id) || (cfg.scope && !row.matches(cfg.scope)) || row.parentElement.closest('[data-session-id]')) continue;
        if (superTarget(row)) continue;
        var input = row.querySelector('input');
        if (!input) continue;
        if (superHidden.has(row)) { pick = { row: row, id: id, input: input }; break; }
        if (!pick) pick = { row: row, id: id, input: input };
      }
      if (pick) {
        superEdit = { id: pick.id, row: pick.row, input: pick.input, item: null, selected: false };
        if (pick.row.getAttribute('data-mmx-super-source') !== pick.id) pick.row.setAttribute('data-mmx-super-source', pick.id);
        if (pick.row.getAttribute('data-mmx-super-editing-row') !== '') pick.row.setAttribute('data-mmx-super-editing-row', '');
        superHidden.add(pick.row);
        superWatchPosition(true);
      }
    }
    return superEdit;
  }
  function superAttachEdit(item, e) {
    if (item.getAttribute('data-mmx-super-editing') !== '') item.setAttribute('data-mmx-super-editing', '');
    if (superPanel && superPanel.getAttribute('data-mmx-super-renaming') !== e.id) superPanel.setAttribute('data-mmx-super-renaming', e.id);
    e.item = item;
    superPositionEdit(e);
  }
  function superRename(id) {
    var row = superSource(id);
    var btn = row && row.querySelector('[data-session-rename-trigger]');
    if (!btn || !btn.isConnected) { superOpen(id, true); return; }
    try {
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 }));
    } catch (err) {}
  }

  function superOpen(id, reveal) {
    superPending = null;
    var target = superTarget(superSource(id));
    if (target && target.isConnected) {
      target.click();
      scheduleApply();
    } else if (reveal) {
      var more = pinnedTruncButton();
      if (more && more.kind === 'expand' && more.btn.getClientRects().length) {
        superPending = { id: id, until: Date.now() + 1500 };
        more.btn.click();
        scheduleApply();
      }
    }
  }

  function superStop(ev) { ev.stopPropagation(); }
  function superStar(id, remove) {
    var b = document.createElement('button');
    b.setAttribute('type', 'button');
    b.setAttribute('data-pinned-no-drag', '');
    b.setAttribute('data-mmx-super-toggle', id);
    b.setAttribute('aria-pressed', String(remove));
    b.setAttribute('title', remove ? '取消超级置顶' : '加入超级置顶');
    b.setAttribute('aria-label', b.getAttribute('title'));
    if (remove) b.textContent = '取消';
    else {
      var ns = 'http://www.w3.org/2000/svg';
      var svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('width', '16'); svg.setAttribute('height', '16');
      svg.setAttribute('aria-hidden', 'true');
      var path = document.createElementNS(ns, 'path');
      path.setAttribute('d', 'M12 2 15 8.5 22 9.5 17 14.5 18.2 21.5 12 18 5.8 21.5 7 14.5 2 9.5 9 8.5Z');
      path.setAttribute('stroke', 'currentColor'); path.setAttribute('stroke-width', '1.7');
      path.setAttribute('stroke-linejoin', 'round'); path.setAttribute('fill', 'none');
      svg.appendChild(path); b.appendChild(svg);
    }
    b.addEventListener('pointerdown', function (ev) {
      ev.stopPropagation();
      if (ev.isTrusted && !superDrag) superSkipClick = null;
    });
    b.addEventListener('mousedown', superStop);
    b.addEventListener('keydown', function (ev) {
      if (!remove || ev.key !== 'Escape') superStop(ev);
    });
    b.addEventListener('click', function (ev) {
      ev.preventDefault(); ev.stopPropagation();
      if (disposed || !ev.isTrusted || !b.isConnected || skipSuperClick(ev)) return;
      var row = b.closest('[data-session-id]');
      if (!remove && (!row || bucketsOf(row) !== id || !row.closest('[data-pinned-section]'))) return;
      if (remove) return removeSuperPin(id);
      addSuperPin(id);
    });
    return b;
  }

  function addSuperPin(id) {
    if (superIds.indexOf(id) >= 0) return;
    ordinaryPinRestores.delete(id);
    superIds.push(id);
    saveSuperPins();
  }

  var ordinaryPinRestores = new Map();
  var ORDINARY_PIN_RESTORE_MS = 30000;
  var ORDINARY_PIN_RESTORE_LIMIT = 32;
  var ORDINARY_PIN_SIDEBAR = '[data-testid="sidebar-sections"]';
  var ordinaryPinLastObservation = null;

  function ordinaryPinScopedRows(sidebar) {
    return Array.from(sidebar.querySelectorAll('[data-session-id]')).filter(function (row) {
      var boundary = row.closest(ORDINARY_PIN_SIDEBAR);
      return row.isConnected && (!boundary || boundary === sidebar);
    });
  }

  function ordinaryPinLocalRow(row) {
    var source = row.getAttribute('data-shortcut-session-source');
    return (!cfg.scope || row.matches(cfg.scope)) && !row.parentElement.closest('[data-session-id]') &&
      (!source || source === 'local');
  }

  function ordinaryPinCapability(row, id) {
    if (!ordinaryPinLocalRow(row)) return null;
    var target = superTarget(row);
    if (!target || target.getAttribute('data-shortcut-session-target') !== id) return null;
    var cap = topmostCapability(row);
    return cap.available ? cap : null;
  }

  function sameOrdinaryPinCapability(a, b) {
    return a.fn === b.fn && a.order === b.order && a.probe === b.probe;
  }

  function ordinaryPinWitness(rows, id) {
    var witness = null;
    for (var i = 0; i < rows.length; i++) {
      var rowId = bucketsOf(rows[i]);
      if (!topmostAutoTopId(rowId)) continue;
      var cap = ordinaryPinCapability(rows[i], rowId);
      if (!cap) continue;
      if (witness && !sameOrdinaryPinCapability(witness, cap)) return null;
      witness = cap;
    }
    if (!witness) return null;
    try { return witness.probe(id, witness.source) ? null : witness; } catch (e) { return null; }
  }

  // Only an observation newer than the response containing our request can
  // lend authority to a write. Keep that proof within this refresh pass.
  function ordinaryPinObservation(payload) {
    if (!payload || payload.available !== true || !Array.isArray(payload.candidates) ||
        !Number.isSafeInteger(payload.startedAtMs) || payload.startedAtMs <= 0 ||
        !Number.isSafeInteger(payload.sequence) || payload.sequence < 0 ||
        !Number.isSafeInteger(payload.observedAtMs) || payload.observedAtMs < payload.startedAtMs) return null;
    var last = ordinaryPinLastObservation;
    if (last && (payload.startedAtMs < last.startedAtMs || (payload.startedAtMs === last.startedAtMs &&
        (payload.sequence < last.sequence || payload.observedAtMs < last.observedAtMs)))) return null;
    ordinaryPinLastObservation = { startedAtMs: payload.startedAtMs, sequence: payload.sequence, observedAtMs: payload.observedAtMs };
    return payload;
  }

  function removeSuperPin(id) {
    var index = superIds.indexOf(id);
    if (index < 0) return;
    // The pinned block and the project blocks are siblings in the host sidebar.
    var sidebar = superPanel && (superPanel.closest(ORDINARY_PIN_SIDEBAR) || superPanel.parentElement);
    superIds.splice(index, 1);
    superTitles.delete(id);
    saveSuperPins();
    enforceNoAutoExpand();
    if (!sidebar || !topmostAutoTopId(id) || ordinaryPinRestores.has(id)) return;
    // A collapsed or hidden native copy still counts, including during rename.
    if (ordinaryPinScopedRows(sidebar).some(function (row) {
      return bucketsOf(row) === id && ordinaryPinLocalRow(row) && row.closest('[data-pinned-section]');
    })) {
      finishOrdinaryPinRestore(id);
      return;
    }
    ordinaryPinRestores.set(id, { sidebar: sidebar, until: Date.now() + ORDINARY_PIN_RESTORE_MS, sent: false });
    scheduleApply();
  }

  function restoreOrdinaryPinsTick(delivery) {
    var requested = [];
    var observation = ordinaryPinObservation(delivery);
    if (!ordinaryPinRestores.size) return requested;
    var paused = superStartPaused();
    var eligible = observation && Array.isArray(observation.restoreEligible) && observation.restoreEligible.length <= ORDINARY_PIN_RESTORE_LIMIT
      ? new Set(observation.restoreEligible) : new Set();
    var rowsBySidebar = new Map();
    ordinaryPinRestores.forEach(function (request, id) {
      var sidebar = request.sidebar;
      if (!sidebar.isConnected || Date.now() >= request.until || superIds.indexOf(id) >= 0) {
        ordinaryPinRestores.delete(id);
        return;
      }
      if (delivery !== undefined && !observation) request.offered = null;
      var all = rowsBySidebar.get(sidebar);
      if (!all) {
        all = ordinaryPinScopedRows(sidebar);
        rowsBySidebar.set(sidebar, all);
      }
      var rows = all.filter(function (row) { return bucketsOf(row) === id; });
      var cap = null;
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (ordinaryPinLocalRow(row) && row.closest('[data-pinned-section]')) {
          finishOrdinaryPinRestore(id);
          return;
        }
        var current = ordinaryPinCapability(row, id);
        if (!current) continue;
        if (cap && !sameOrdinaryPinCapability(cap, current)) return;
        cap = current;
      }
      var mayRequest = !rows.length && !request.sent;
      var offered = request.offered;
      if (mayRequest && sidebar.matches(ORDINARY_PIN_SIDEBAR) && !cfg.scope && observation && offered &&
          offered.startedAtMs === observation.startedAtMs && offered.sequence < observation.sequence &&
          eligible.has(id) && !paused && !hostCallBusy() && !hostPassUsed) {
        cap = ordinaryPinWitness(all, id);
      }
      if (cap && steadyRawIndex(cap, id) >= 0) {
        finishOrdinaryPinRestore(id);
        return;
      }
      var lockSlot = cap && !paused && !request.sent ? topmostLockSlot(cap) : null;
      var ticket = lockSlot && !lockSlot.blocked ? hostCallTake() : null;
      if (!ticket) {
        if (mayRequest && requested.length < ORDINARY_PIN_RESTORE_LIMIT) requested.push(id);
        return;
      }
      request.sent = true;
      var result;
      try {
        result = cap.fn(id, true, topmostTargetSlot(cap, [], id, lockSlot));
      } catch (e) {
        hostCallRelease(ticket);
        return;
      }
      // Even if the host is slow or fails, never send this request twice. A
      // late retry could race the user's own subsequent unpin.
      Promise.resolve(result).then(function (pinned) {
        if (!hostCallRelease(ticket)) return;
        if (pinned === true && ordinaryPinRestores.get(id) === request) finishOrdinaryPinRestore(id);
        scheduleApply();
      }, function () {
        hostCallRelease(ticket);
      });
    });
    if (observation) {
      requested.forEach(function (id) { ordinaryPinRestores.get(id).offered = ordinaryPinLastObservation; });
    }
    return requested;
  }

  function finishOrdinaryPinRestore(id) {
    ordinaryPinRestores.delete(id);
    // Both actions may refer to the same id. The explicit removal takes
    // precedence and its restored native slot is enough to acknowledge it.
    if (newMainState.current.some(function (candidate) { return candidate.id === id; })) {
      newMainState.records[id] = { status: 'done', reason: 'ordinary-pin-restored' };
    }
  }

  function saveSuperPins() {
    cancelSuperDrag();
    superPending = null;
    try {
      localStorage.setItem(superKey, JSON.stringify(superIds));
      superUnsaved = false;
    } catch (e) { superUnsaved = true; }
    syncSuperPins();
  }

  // Capture keeps the release on the title even over a star. A fresh press
  // always clears suppression, including when the browser omitted the click.
  var superDrag = null, superSkipClick = null;
  function skipSuperClick(ev) {
    if (superSkipClick === null || ev.detail === 0 || (ev.pointerId != null && ev.pointerId !== superSkipClick)) return false;
    superSkipClick = null;
    ev.preventDefault();
    return true;
  }
  function cancelSuperDrag() {
    var d = superDrag;
    if (!d) return;
    superDrag = null;
    superSkipClick = d.pointerId;
    if (d.mark) d.mark.removeAttribute('data-mmx-drop');
    superPanel.removeAttribute('data-mmx-dragging');
    window.removeEventListener('keydown', superEscape, true);
    window.removeEventListener('blur', cancelSuperDrag);
    window.removeEventListener('visibilitychange', cancelSuperDrag, true);
    window.removeEventListener('lostpointercapture', superCaptureLost, true);
    window.removeEventListener('scroll', superDropSlot, true);
    try { if (d.open.releasePointerCapture) d.open.releasePointerCapture(d.pointerId); } catch (e) {}
  }
  function superDragDetached(d, sec) {
    return !d.open.isConnected || sec !== d.section || (sec && superPanel.nextSibling !== sec);
  }
  function superCaptureLost(ev) {
    // A removed capture target delivers lostpointercapture to the document.
    if (superDrag && ev.target === document && ev.pointerId === superDrag.pointerId) cancelSuperDrag();
  }
  function superEscape(ev) {
    if (ev.key === 'Escape') cancelSuperDrag();
  }
  function superDropSlot() {
    var d = superDrag;
    if (!d || !d.moved) return -1;
    // Pointer capture targets the title even outside the visible scroll area.
    var hit = document.elementFromPoint(d.x, d.y);
    var row = hit && hit.closest('[data-mmx-super-id]');
    var slot = -1, mark = null, edge;
    if (row && row.parentElement === superPanel) {
      var id = row.getAttribute('data-mmx-super-id');
      if (superItems.get(id) === row) {
        var rect = row.getBoundingClientRect();
        var after = d.y >= (rect.top + rect.bottom) / 2;
        slot = superIds.indexOf(id) + (after ? 1 : 0);
        mark = row;
        edge = after ? 'after' : 'before';
      }
    }
    if (d.mark && d.mark !== mark) d.mark.removeAttribute('data-mmx-drop');
    d.mark = mark;
    if (mark && mark.getAttribute('data-mmx-drop') !== edge) mark.setAttribute('data-mmx-drop', edge);
    return slot;
  }
  function superPointer(ev) {
    var d = superDrag;
    if (!d || d.open !== ev.target || d.pointerId !== ev.pointerId || !ev.isTrusted) return;
    ev.stopPropagation();
    if (ev.type === 'pointercancel' || ev.type === 'lostpointercapture' || !d.open.isConnected ||
        (ev.type === 'pointerup' && superDragDetached(d, document.querySelector('[data-pinned-section]')))) {
      cancelSuperDrag();
      return;
    }
    d.x = ev.clientX; d.y = ev.clientY;
    if (!d.moved && Math.hypot(d.x - d.startX, d.y - d.startY) >= 5) {
      d.moved = true;
      superPanel.setAttribute('data-mmx-dragging', '');
    }
    var slot = superDropSlot();
    if (ev.type !== 'pointerup') return;
    cancelSuperDrag();
    if (!d.moved) { superSkipClick = null; return; }
    var from = superIds.indexOf(d.id);
    if (slot < 0 || from < 0) return;
    if (slot > from) slot--;
    if (slot === from) return;
    superIds.splice(from, 1);
    superIds.splice(slot, 0, d.id);
    saveSuperPins();
  }

  function superItem(id) {
    var item = document.createElement('div');
    item.setAttribute('data-mmx-super-id', id);
    var open = document.createElement('button');
    open.setAttribute('type', 'button');
    open.addEventListener('pointerdown', function (ev) {
      ev.stopPropagation();
      if (!ev.isTrusted || disposed || ev.button !== 0 || superDrag) return;
      superSkipClick = null;
      if ((ev.pointerType && ev.pointerType !== 'mouse') || superIds.length < 2) return;
      try { if (open.setPointerCapture) open.setPointerCapture(ev.pointerId); } catch (e) { return; }
      superDrag = { open: open, id: id, pointerId: ev.pointerId, startX: ev.clientX, startY: ev.clientY,
        section: document.querySelector('[data-pinned-section]') };
      window.addEventListener('keydown', superEscape, true);
      window.addEventListener('blur', cancelSuperDrag);
      window.addEventListener('visibilitychange', cancelSuperDrag, true);
      window.addEventListener('lostpointercapture', superCaptureLost, true);
      window.addEventListener('scroll', superDropSlot, true);
    });
    open.addEventListener('mousedown', superStop);
    ['pointermove', 'pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (type) {
      open.addEventListener(type, superPointer);
    });
    open.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (skipSuperClick(ev)) return;
      if (!disposed && ev.isTrusted && open.isConnected && superIds.indexOf(id) >= 0) {
        if (ev.detail > 1) superRename(id); else superOpen(id, true);
      }
    });
    item.appendChild(open);
    item.appendChild(superStar(id, true));
    return item;
  }

  // Keep the exact slot through a frame with neither section nor source.
  // Never discover a new parent from a matching session elsewhere.
  var superAnchor = null;
  function syncSuperPins(countSummary) {
    superStartOrderTick();
    var sec = document.querySelector('[data-pinned-section]');
    var ids = new Set(superIds);
    var edit = superSyncEdit(sec, ids);
    superHidden.forEach(function (row) {
      var editing = edit && edit.row === row;
      if (!sec || !sec.contains(row) || !ids.has(bucketsOf(row)) || (!superTarget(row) && !editing) ||
          (cfg.scope && !row.matches(cfg.scope)) || row.parentElement.closest('[data-session-id]')) {
        row.removeAttribute('data-mmx-super-source'); superHidden.delete(row);
      }
    });
    superButtons.forEach(function (b, row) {
      var ed = edit && edit.row === row;
      if (!sec || !sec.contains(row) || !b.isConnected || (!superTarget(row) && !ed) || (cfg.scope && !row.matches(cfg.scope)) || bucketsOf(row) !== b.getAttribute('data-mmx-super-toggle') || ids.has(bucketsOf(row))) {
        b.remove(); superButtons.delete(row);
      }
    });
    // A disappearing pinned section need not mean the sidebar was unmounted.
    // Stay only at the original insertion point, with a live matching source.
    if (superAnchor && (sec || !superAnchor.parent.isConnected)) superAnchor = null;
    var sidebar = sec ? sec.parentElement : superAnchor ? superAnchor.parent : superPanel && superPanel.parentElement;
    if (superDrag && superDragDetached(superDrag, sec)) cancelSuperDrag();
    if (!sidebar || !sidebar.isConnected) {
      superTitles.clear(); superPending = null;
      return;
    }
    if (sec && superPanel && superPanel.parentElement !== sec.parentElement) {
      superTitles.clear(); superPending = null;
    }
    if (!superPanel) {
      superPanel = document.createElement('div');
      superPanel.id = 'mmx-super-pins';
      var header = document.createElement('div');
      header.textContent = '超级置顶';
      var hint = document.createElement('span');
      hint.textContent = '悬停置顶会话，点 ☆ 加入';
      header.appendChild(hint);
      superPanel.appendChild(header);
    }
    if (sec && superPanel.nextSibling !== sec) sec.parentElement.insertBefore(superPanel, sec);
    var note = superPanel.firstElementChild.querySelector('span');
    var message = superUnsaved ? '未能保存，重启后更改会丢失' : '悬停置顶会话，点 ☆ 加入';
    if (note.textContent !== message) {
      note.textContent = message;
      note.className = superUnsaved ? 'mmx-super-warning' : '';
    }
    var rows = sec ? sec.querySelectorAll('[data-session-id]') : [];
    var sources = new Map();
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i], id = bucketsOf(row);
      if (!id || (cfg.scope && !row.matches(cfg.scope)) || row.parentElement.closest('[data-session-id]')) continue;
      var main = superTarget(row);
      if (!main && !(edit && edit.row === row)) continue;
      if (ids.has(id)) { sources.set(id, row); continue; }
      var host = main.parentElement;
      var star = superButtons.get(row);
      if (!star) { star = superStar(id, false); superButtons.set(row, star); }
      if (star.parentElement !== host) host.appendChild(star);
    }
    if (sources.size < ids.size) {
      var all = sidebar.querySelectorAll('[data-session-id]');
      for (var j = 0; j < all.length; j++) {
        var key = bucketsOf(all[j]);
        if (ids.has(key) && !sources.has(key) && superTarget(all[j]) && (!cfg.scope || all[j].matches(cfg.scope))) sources.set(key, all[j]);
      }
    }
    if (!sec && !sources.size) {
      cancelSuperDrag();
      if (!superAnchor && superPanel.isConnected) {
        var slot = Array.prototype.indexOf.call(sidebar.childNodes, superPanel);
        // Save the host slot before both nodes disappear, not the temporary bar.
        if (slot > 0 && sidebar.childNodes[slot - 1].id === SUMMARY_ID) slot--;
        superAnchor = { parent: sidebar, before: sidebar.childNodes[slot - 1], after: superPanel.nextSibling, slot: slot };
        superPanel.remove();
      }
      superTitles.clear(); superPending = null;
      return;
    }
    if (superAnchor) {
      var after = superAnchor.after, before = superAnchor.before;
      var ref = after && after.parentElement === sidebar ? after :
        before && before.parentElement === sidebar ? before.nextSibling : sidebar.childNodes[superAnchor.slot];
      sidebar.insertBefore(superPanel, ref || null);
      superAnchor = null;
    }
    superItems.forEach(function (item, id) {
      if (!ids.has(id)) { item.remove(); superItems.delete(id); }
    });
    superIds.forEach(function (id, index) {
      var item = superItems.get(id);
      if (!item) { item = superItem(id); superItems.set(id, item); }
      var editing = !!(edit && edit.id === id);
      var source = sources.get(id), target = superTarget(source);
      var text = target && (target.querySelector('span.flex-1.truncate') || target).textContent.trim();
      if (text) superTitles.set(id, text);
      var label = superTitles.get(id) || '会话暂未加载';
      var open = item.firstElementChild;
      if (open.textContent !== label) open.textContent = label;
      var tip = source ? label : label + ' · 会话暂未加载，点击重试';
      if (superIds.length > 1) tip += ' · 拖动排序';
      if (open.getAttribute('title') !== tip) open.setAttribute('title', tip);
      var bucket = (cfg.status || {})[id] || cloudState.get(id);
      if (!editing) {
        var selected = target && (target.classList.contains('bg-bg_interaction_tertiary_hover') || target.getAttribute('aria-selected') === 'true');
        var cls = (selected ? 'mmx-super-active ' : '') + (DOT_SEMANTIC[bucket] && (bucket !== 'done' || cfg.showDone) ? 'mmx-super-' + bucket : '');
        if (item.className !== cls) item.className = cls;
      }
      var at = superPanel.children[index + 1];
      if (at !== item) superPanel.insertBefore(item, at || null);
      if (editing) superAttachEdit(item, edit);
      if (countSummary && (bucket === 'running' || bucket === 'waiting') && item.isConnected &&
          !item.closest('[hidden]') && (typeof item.checkVisibility !== 'function' ||
          item.checkVisibility({ visibilityProperty: true }))) countSummary(id, bucket);
      // Keep the original button mounted for forwarding, DnD order and counts.
      var linked = !!((target || (editing && edit.row === source)) && sec && sec.contains(source) && !source.parentElement.closest('[data-session-id]'));
      if (item.hasAttribute('data-mmx-super-fallback') === linked) {
        if (linked) item.removeAttribute('data-mmx-super-fallback'); else item.setAttribute('data-mmx-super-fallback', '');
      }
      if (linked) {
        if (source.getAttribute('data-mmx-super-source') !== id) source.setAttribute('data-mmx-super-source', id);
        superHidden.add(source);
      }
    });
    if (superPending && Date.now() > superPending.until) superPending = null;
    if (superPending && sources.has(superPending.id)) superOpen(superPending.id, false);
  }

  function disposeSuperPins() {
    ordinaryPinRestores.clear();
    cancelSuperDrag();
    superEndEdit(true);
    superHidden.forEach(function (row) { row.removeAttribute('data-mmx-super-source'); });
    superHidden.clear();
    superButtons.forEach(function (b) { b.remove(); });
    superButtons.clear(); superItems.clear(); superTitles.clear();
    if (superPanel) superPanel.remove();
    superAnchor = superPanel = superPending = null;
  }

  var sideChatIds = new Set();
  var sideChatMenuState = null;
  var sideChatMenuObserver = null;
  var sideChatMenuRetry = 0;
  var sideChatMenuPopup = null;
  var sideChatMenuHide = 0;
  var sideChatMenuCleanup = null;
  var sideChatMenuCloseCleanup = null;
  var sideChatMenuRetryLeft = 0;
  var sideChatMenuPointerDown = null;
  var sideChatMenuPointerUpTimer = 0;
  var SIDECHAT_MENU_ATTR = 'data-mmx-sidechat-copy-menu';
  var SIDECHAT_MENU_SELECTOR = '.sidechat-context-menu[role="menu"], .sidechat-context-menu [role="menu"]';
  var SIDECHAT_MENU_POPUP_ATTR = 'data-mmx-sidechat-copy-popup';
  var SIDECHAT_MENU_POPUP_SELECTOR = '[' + SIDECHAT_MENU_POPUP_ATTR + '="1"]';
  var SIDECHAT_MENU_RETRY_MS = 25;
  var SIDECHAT_MENU_RETRY_LIMIT = 24;

  function setSideChatSessionIds(ids) {
    sideChatIds.clear();
    if (!Array.isArray(ids)) return;
    for (var i = 0; i < ids.length; i++) {
      if (typeof ids[i] === 'string' && /^session_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ids[i])) sideChatIds.add(ids[i]);
    }
  }

  function sideChatSessionId(tab) {
    if (!tab || !tab.getAttribute) return null;
    var testId = tab.getAttribute('data-testid') || '';
    var activityId = testId.indexOf('sidechat-tab-') === 0 ? testId.slice(13) : '';
    if (!activityId) return null;

    // Fiber is tab-bound. Search tab and its ancestors before any DOM fallback.
    var seenFibers = new WeakSet();
    function propsSessionId(fiber) {
      var chat = fiber && fiber.memoizedProps && fiber.memoizedProps.chat;
      if (!chat || chat.clientKey !== activityId) return null;
      return typeof chat.serverId === 'string' && sideChatIds.has(chat.serverId) ? chat.serverId : null;
    }
    function stateSessionId(fiber) {
      for (var state = fiber && fiber.memoizedState, hops = 0; state && hops < 40; state = state.next, hops++) {
        var pair = state.current;
        if (!pair) continue;
        var pairLength = Array.isArray(pair) ? pair.length : 2;
        for (var i = 0; i + 1 < pairLength; i++) {
          if (pair[i] === activityId && typeof pair[i + 1] === 'string' && sideChatIds.has(pair[i + 1])) return pair[i + 1];
        }
      }
      return null;
    }
    for (var node = tab, ancestors = 0; node && ancestors < 8; node = node.parentElement, ancestors++) {
      for (var f = fiberOf(node), hops = 0; f && hops < 40; f = f.return, hops++) {
        if (seenFibers.has(f)) continue;
        seenFibers.add(f);
        var fiberSessionId = propsSessionId(f) || stateSessionId(f);
        if (fiberSessionId) return fiberSessionId;
      }
    }

    // DOM fallback requires an explicit tab-to-pane binding.
    var paneId = tab.getAttribute('aria-controls') || tab.getAttribute('data-pane-id') || '';
    var pane = paneId && document.getElementById ? document.getElementById(paneId) : null;
    if (!pane) return null;
    var partId = pane.getAttribute('data-part-id') || '';
    var domMatch = /^part-(session_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(?:-|$)/i.exec(partId);
    if (domMatch && sideChatIds.has(domMatch[1])) return domMatch[1];
    var parts = pane.querySelectorAll('[data-part-id^="part-session_"]');
    for (var p = 0; p < parts.length; p++) {
      partId = parts[p].getAttribute('data-part-id') || '';
      domMatch = /^part-(session_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(?:-|$)/i.exec(partId);
      if (domMatch && sideChatIds.has(domMatch[1])) return domMatch[1];
    }
    return null;
  }

  function clearSideChatMenuHide() {
    if (sideChatMenuHide) { window.clearTimeout(sideChatMenuHide); sideChatMenuHide = 0; }
  }

  function clearSideChatMenuRetry() {
    if (sideChatMenuRetry) { window.clearTimeout(sideChatMenuRetry); sideChatMenuRetry = 0; }
    sideChatMenuRetryLeft = 0;
  }

  function clearSideChatMenuPointerDown() {
    if (sideChatMenuPointerUpTimer) { window.clearTimeout(sideChatMenuPointerUpTimer); sideChatMenuPointerUpTimer = 0; }
    sideChatMenuPointerDown = null;
  }

  // Host closes its native menu on pointerdown; keep our portal popup until click.
  function sideChatMenuKeepForPointerDown() {
    return !!(sideChatMenuPointerDown && sideChatMenuPointerDown === sideChatMenuPopup && sideChatMenuPopup.isConnected);
  }

  function removeSideChatPortals() {
    if (sideChatMenuPopup) {
      try { sideChatMenuPopup.remove(); } catch (e) {}
      sideChatMenuPopup = null;
    }
    var popups = document.querySelectorAll(SIDECHAT_MENU_POPUP_SELECTOR);
    for (var i = 0; i < popups.length; i++) {
      try { popups[i].remove(); } catch (e) {}
    }
  }

  function removeSideChatMenuItems() {
    var items = document.querySelectorAll('[' + SIDECHAT_MENU_ATTR + ']');
    for (var i = 0; i < items.length; i++) items[i].remove();
    clearSideChatMenuPointerDown();
    clearSideChatMenuHide();
    if (sideChatMenuCleanup) {
      try { sideChatMenuCleanup(); } catch (e) {}
      sideChatMenuCleanup = null;
    }
    removeSideChatPortals();
  }

  function registerSideChatMenuCloseListeners() {
    if (sideChatMenuCloseCleanup) return;
    var onDocMouseDown = function (ev) {
      if (!sideChatMenuState) return;
      var target = ev && ev.target;
      if (sideChatMenuPopup && target && sideChatMenuPopup.contains(target)) return;
      var openMenu = sideChatMenuState.menu;
      if (openMenu && target && openMenu.contains && openMenu.contains(target)) return;
      stopSideChatMenu();
    };
    var onDocKeyDown = function (ev) {
      if (ev && ev.key === 'Escape') stopSideChatMenu();
    };
    var onDocPointerUp = function (ev) {
      if (!sideChatMenuPointerDown) return;
      var owner = sideChatMenuPointerDown;
      var target = ev && ev.target;
      if (owner === sideChatMenuPopup && target && owner.contains && owner.contains(target)) {
        // Click (if any) fires in this same task; the 0ms fallback covers missing click.
        if (sideChatMenuPointerUpTimer) window.clearTimeout(sideChatMenuPointerUpTimer);
        sideChatMenuPointerUpTimer = window.setTimeout(function () {
          sideChatMenuPointerUpTimer = 0;
          if (sideChatMenuPointerDown === owner) stopSideChatMenu();
        }, 0);
        return;
      }
      stopSideChatMenu();
    };
    var onDocPointerCancel = function () {
      if (sideChatMenuPointerDown) stopSideChatMenu();
    };
    document.addEventListener('mousedown', onDocMouseDown, true);
    document.addEventListener('keydown', onDocKeyDown, true);
    document.addEventListener('pointerup', onDocPointerUp, true);
    document.addEventListener('pointercancel', onDocPointerCancel, true);
    sideChatMenuCloseCleanup = function () {
      document.removeEventListener('mousedown', onDocMouseDown, true);
      document.removeEventListener('keydown', onDocKeyDown, true);
      document.removeEventListener('pointerup', onDocPointerUp, true);
      document.removeEventListener('pointercancel', onDocPointerCancel, true);
    };
  }

  function clearSideChatMenuCloseListeners() {
    if (sideChatMenuCloseCleanup) {
      try { sideChatMenuCloseCleanup(); } catch (e) {}
      sideChatMenuCloseCleanup = null;
    }
  }

  function stopSideChatMenu() {
    sideChatMenuState = null;
    clearSideChatMenuRetry();
    removeSideChatMenuItems();
    clearSideChatMenuCloseListeners();
  }

  function scheduleSideChatMenuRetry() {
    if (sideChatMenuRetry) return;
    clearSideChatMenuRetry();
    sideChatMenuRetryLeft = SIDECHAT_MENU_RETRY_LIMIT;
    var tick = function () {
      sideChatMenuRetry = 0;
      if (disposed || !sideChatMenuState) return;
      if (sideChatMenuRetryLeft <= 0) { if (!sideChatMenuKeepForPointerDown()) stopSideChatMenu(); return; }
      sideChatMenuRetryLeft -= 1;
      injectSideChatMenu(true);
      if (!sideChatMenuState) return;
      var currentMenu = sideChatMenuState.menu;
      if (currentMenu && currentMenu.querySelector('[' + SIDECHAT_MENU_ATTR + ']') &&
          sideChatMenuPopup && sideChatMenuPopup.isConnected) return;
      if (sideChatMenuRetryLeft <= 0) { if (!sideChatMenuKeepForPointerDown()) stopSideChatMenu(); return; }
      sideChatMenuRetry = window.setTimeout(tick, SIDECHAT_MENU_RETRY_MS);
    };
    sideChatMenuRetry = window.setTimeout(tick, SIDECHAT_MENU_RETRY_MS);
  }

  function sideChatMenuVisible(menu) {
    for (var node = menu; node && node.nodeType === 1; node = node.parentElement) {
      var style = node.style;
      if (style && (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none')) return false;
      if (node.hasAttribute && (node.hasAttribute('hidden') || node.getAttribute('aria-hidden') === 'true')) return false;
      var cls = node.getAttribute && node.getAttribute('class');
      if (cls && /(^|\s)ant-dropdown-hidden(\s|$)/.test(cls)) return false;
      // Closed host menus stay mounted with leave classes; enter animations (zero size) must pass.
      if (cls && /(^|\s)(?:ant-[\w-]+-)?leave(?:-start|-active)?(\s|$)/.test(cls)) return false;
      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        try {
          var cs = window.getComputedStyle(node);
          if (cs && cs.pointerEvents === 'none') return false;
        } catch (e) {}
      }
    }
    return true;
  }

  function sideChatTabHostInfo(tab) {
    // Each SideChat tab sits under an rc-trigger whose ref binds nativeElement (tab)
    // to popupElement (portal menu). That is the durable tab->menu link; portal DOM
    // is outside the tab subtree and closed menus stay mounted.
    for (var start = tab, depth = 0; start && start.nodeType === 1 && depth < 4; start = start.parentElement, depth++) {
      for (var fiber = fiberOf(start), up = 0; fiber && up < 48; fiber = fiber.return, up++) {
        var ref = fiber.ref && fiber.ref.current;
        if (!ref || !ref.nativeElement || !('popupElement' in ref)) continue;
        if (ref.nativeElement.contains && !ref.nativeElement.contains(tab)) continue;
        var props = fiber.memoizedProps || {};
        var popup = ref.popupElement;
        var marker = typeof props.popupClassName === 'string' ? props.popupClassName : '';
        if (popup && popup.getAttribute) marker += ' ' + (popup.getAttribute('class') || '');
        var menu = null;
        if (popup && popup.nodeType === 1) {
          if (popup.matches && popup.matches(SIDECHAT_MENU_SELECTOR)) menu = popup;
          else if (popup.querySelector) menu = popup.querySelector(SIDECHAT_MENU_SELECTOR);
        }
        // A trigger counts only when its marker or a selector-matched menu proves it
        // is the SideChat context menu; tooltip triggers must not block the tab lookup.
        if (marker.indexOf('sidechat-context-menu') < 0 && !menu) continue;
        // Real host wraps one tab per trigger. Shared ancestor triggers (multiple tabs)
        // stay unlinked so bounded retry can recover; never inject across tabs.
        var hostedTabs = ref.nativeElement.querySelectorAll
          ? ref.nativeElement.querySelectorAll('[data-testid^="sidechat-tab-"][role="tab"]')
          : [];
        if (hostedTabs.length !== 1 || hostedTabs[0] !== tab) {
          return { hasTrigger: false, linked: false, menu: null };
        }
        return { hasTrigger: true, linked: true, menu: menu };
      }
    }
    return { hasTrigger: false, linked: false, menu: null };
  }

  function injectSideChatMenu(fromRetry) {
    if (disposed || !sideChatMenuState) return;
    var state = sideChatMenuState;
    if (!state.tab || !state.tab.isConnected || !sideChatIds.has(state.sessionId)) {
      stopSideChatMenu();
      return;
    }
    var menus = document.querySelectorAll(SIDECHAT_MENU_SELECTOR);
    var link = sideChatTabHostInfo(state.tab);
    var menu = state.menu;
    if (menu && (!link.linked || menu !== link.menu)) {
      if (sideChatMenuKeepForPointerDown()) return;
      // Tab trigger now points at another host (or none): old node must never keep receiving items.
      var staleItems = menu.querySelectorAll('[' + SIDECHAT_MENU_ATTR + ']');
      for (var s = 0; s < staleItems.length; s++) staleItems[s].remove();
      removeSideChatMenuItems();
      state.menu = null;
      menu = null;
    }
    if (menu) {
      var current = false;
      for (var k = 0; k < menus.length; k++) {
        if (menus[k] === menu) { current = true; break; }
      }
      if (!current || !menu.isConnected || !sideChatMenuVisible(menu) || !menu.querySelector('[role="menuitem"]')) {
        if (sideChatMenuKeepForPointerDown()) return;
        // Old node identity is gone. Drop owned DOM/listeners (including a detached
        // old menu), keep tab/session so retry can bind a replacement menu.
        var oldItems = menu.querySelectorAll('[' + SIDECHAT_MENU_ATTR + ']');
        for (var j = 0; j < oldItems.length; j++) oldItems[j].remove();
        removeSideChatMenuItems();
        state.menu = null;
        menu = null;
        if (!fromRetry && !sideChatMenuRetry && sideChatMenuRetryLeft === 0) scheduleSideChatMenuRetry();
      }
    }
    if (!menu) {
      // Fail closed: inject only into the menu proven bound to this tab's trigger.
      // A missing link or unmounted menu waits for bounded retry; never guess globally.
      menu = link.linked ? link.menu : null;
      if (menu && (!menu.isConnected || !sideChatMenuVisible(menu) || !menu.querySelector('[role="menuitem"]'))) menu = null;
      if (!menu) {
        if (!fromRetry && !sideChatMenuRetry && sideChatMenuRetryLeft === 0) scheduleSideChatMenuRetry();
        return;
      }
      state.menu = menu;
    }
    var injected = menu.querySelector('[' + SIDECHAT_MENU_ATTR + ']');
    if (injected) {
      clearSideChatMenuRetry();
      if (sideChatMenuPopup && sideChatMenuPopup.isConnected && sideChatMenuCleanup) return;
      removeSideChatMenuItems();
    }
    if (menu.querySelector('[' + SIDECHAT_MENU_ATTR + ']')) return;
    if (sideChatMenuKeepForPointerDown()) return;
    removeSideChatMenuItems();
    var hostItem = menu.querySelector('[role="menuitem"]');
    if (hostItem) {
      var hostInner = hostItem.querySelector('.matrix-menu-item');
      var hostText = hostInner ? hostInner.querySelector('.desktop-text-ui-body') : null;
      var li = document.createElement('li');
      li.setAttribute('role', 'menuitem');
      li.setAttribute('tabindex', '0');
      li.setAttribute('aria-haspopup', 'true');
      li.setAttribute('data-mavis-menu-item-key', 'mmx-copy-sidechat-session-id');
      li.setAttribute(SIDECHAT_MENU_ATTR, '1');
      li.className = 'ant-dropdown-menu-submenu ant-dropdown-menu-submenu-vertical' + (hostItem.className ? ' ' + hostItem.className : '');
      var subTitle = document.createElement('div');
      subTitle.className = 'ant-dropdown-menu-submenu-title';
      subTitle.style.display = 'flex';
      subTitle.style.alignItems = 'center';
      subTitle.style.justifyContent = 'space-between';
      subTitle.style.width = '100%';
      subTitle.style.boxSizing = 'border-box';
      var title = document.createElement('span');
      title.className = hostItem.firstElementChild ? hostItem.firstElementChild.className : 'ant-dropdown-menu-title-content';
      title.style.flex = '1 1 auto';
      title.style.minWidth = '0';
      var inner = document.createElement('div');
      inner.className = hostInner && hostInner.className ? hostInner.className : 'matrix-menu-item px-2 py-1 flex items-center';
      var label = document.createElement('div');
      label.className = hostText && hostText.className ? hostText.className : 'desktop-text-ui-body flex min-w-0 flex-1 items-center';
      label.textContent = '复制';
      inner.appendChild(label);
      title.appendChild(inner);
      var arrow = document.createElement('span');
      arrow.className = 'ant-dropdown-menu-submenu-arrow';
      arrow.style.flex = '0 0 auto';
      arrow.style.marginLeft = '8px';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '›';
      subTitle.appendChild(title);
      subTitle.appendChild(arrow);
      li.appendChild(subTitle);
      var popup = document.createElement('div');
      popup.className = 'ant-dropdown mavis-dropdown-root-sub-menu mavis-sidebar-copy-popup';
      popup.setAttribute(SIDECHAT_MENU_POPUP_ATTR, '1');
      popup.style.position = 'fixed';
      popup.style.left = '0px';
      popup.style.top = '0px';
      popup.style.zIndex = '1000';
      popup.style.display = 'none';
      popup.style.backgroundColor = '#fff';
      popup.style.borderRadius = '12px';
      popup.style.boxShadow = 'rgba(10, 10, 10, 0.09) 0px 0px 0px 0.5px inset, rgba(10, 10, 10, 0.09) 0px 0px 20px 0px';
      popup.style.overflow = 'hidden';
      li.setAttribute('aria-expanded', 'false');
      var subUl = document.createElement('ul');
      subUl.setAttribute('role', 'menu');
      subUl.className = 'ant-dropdown-menu ant-dropdown-menu-sub ant-dropdown-menu-vertical';
      subUl.style.backgroundColor = '#fff';
      var copyItem = document.createElement('li');
      copyItem.setAttribute('role', 'menuitem');
      copyItem.setAttribute('tabindex', '0');
      copyItem.className = hostItem.className || 'ant-dropdown-menu-item';
      var copyTitle = document.createElement('span');
      copyTitle.className = title.className;
      var copyInner = document.createElement('div');
      copyInner.className = inner.className;
      var copyLabel = document.createElement('div');
      copyLabel.className = label.className;
      copyLabel.textContent = '复制会话 ID';
      copyInner.appendChild(copyLabel);
      copyTitle.appendChild(copyInner);
      copyItem.appendChild(copyTitle);
      var pointer = null;
      var pointerWasInside = false;
      var pointInRect = function (rect, x, y) {
        return !!rect && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      };
      var pointerInSpan = function () {
        if (!pointer) return false;
        var popupRect = popup.getBoundingClientRect ? popup.getBoundingClientRect() : null;
        var liRect = li.getBoundingClientRect ? li.getBoundingClientRect() : null;
        return pointInRect(popupRect, pointer.x, pointer.y) || pointInRect(liRect, pointer.x, pointer.y);
      };
      var hideSub = function () {
        clearSideChatMenuHide();
        pointer = null;
        pointerWasInside = false;
        popup.style.display = 'none';
        li.setAttribute('aria-expanded', 'false');
      };
      var positionSub = function () {
        var rect = li.getBoundingClientRect ? li.getBoundingClientRect() : { left: 0, top: 0, right: 0 };
        var popupRect = popup.getBoundingClientRect ? popup.getBoundingClientRect() : null;
        var width = popupRect ? popupRect.width : 0;
        var height = popupRect ? popupRect.height : 0;
        var viewWidth = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 0;
        var viewHeight = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 0;
        var left = rect.right + 2;
        var top = rect.top;
        if (viewWidth && left + width > viewWidth) left = Math.max(0, rect.left - width - 2);
        if (viewHeight && height && top + height > viewHeight) top = Math.max(0, viewHeight - height);
        popup.style.left = Math.max(0, left) + 'px';
        popup.style.top = Math.max(0, top) + 'px';
      };
      var showSub = function () {
        clearSideChatMenuHide();
        popup.style.display = 'block';
        li.setAttribute('aria-expanded', 'true');
        positionSub();
      };
      var scheduleHide = function () {
        clearSideChatMenuHide();
        if (pointerInSpan()) return;
        var owner = popup;
        sideChatMenuHide = window.setTimeout(function () {
          sideChatMenuHide = 0;
          if (sideChatMenuPopup !== owner) return;
          // Pointer already in popup/trigger wins over a stale leave timer.
          // Do not re-arm: pointermove leaving both sides arms a fresh timer.
          if (pointerInSpan()) return;
          hideSub();
        }, 160);
      };
      var onPointerMove = function (ev) {
        if (!ev || typeof ev.clientX !== 'number' || typeof ev.clientY !== 'number') return;
        pointer = { x: ev.clientX, y: ev.clientY };
        if (sideChatMenuPopup !== popup || popup.style.display !== 'block') return;
        if (pointerInSpan()) {
          pointerWasInside = true;
          clearSideChatMenuHide();
        } else if (pointerWasInside) {
          pointerWasInside = false;
          scheduleHide();
        }
      };
      var onFocusOut = function (ev) {
        var next = ev && ev.relatedTarget;
        if (next && (li.contains(next) || popup.contains(next))) return;
        scheduleHide();
      };
      li.addEventListener('mouseenter', showSub);
      li.addEventListener('mouseleave', scheduleHide);
      li.addEventListener('focusin', showSub);
      li.addEventListener('focusout', onFocusOut);
      popup.addEventListener('mouseenter', showSub);
      popup.addEventListener('mouseleave', scheduleHide);
      popup.addEventListener('focusin', showSub);
      popup.addEventListener('focusout', onFocusOut);
      var onPopupPointerDown = function (ev) {
        if (!ev || ev.isTrusted !== true || sideChatMenuPopup !== popup) return;
        var target = ev.target;
        if (!target || !popup.contains(target)) return;
        clearSideChatMenuPointerDown();
        sideChatMenuPointerDown = popup;
      };
      popup.addEventListener('pointerdown', onPopupPointerDown, true);
      document.addEventListener('pointermove', onPointerMove, true);
      sideChatMenuCleanup = function () {
        popup.removeEventListener('pointerdown', onPopupPointerDown, true);
        document.removeEventListener('pointermove', onPointerMove, true);
        li.removeEventListener('mouseenter', showSub);
        li.removeEventListener('mouseleave', scheduleHide);
        li.removeEventListener('focusin', showSub);
        li.removeEventListener('focusout', onFocusOut);
        popup.removeEventListener('mouseenter', showSub);
        popup.removeEventListener('mouseleave', scheduleHide);
        popup.removeEventListener('focusin', showSub);
        popup.removeEventListener('focusout', onFocusOut);
      };
      copyItem.addEventListener('click', function (ev) {
        if (!ev || ev.isTrusted !== true) return;
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            var pending = navigator.clipboard.writeText(state.sessionId);
            if (pending && typeof pending.catch === 'function') pending.catch(function () {});
          }
        } catch (e) {}
        stopSideChatMenu();
      });
      subUl.appendChild(copyItem);
      popup.appendChild(subUl);
      var portalRoot = document.body || document.documentElement;
      if (portalRoot) portalRoot.appendChild(popup);
      sideChatMenuPopup = popup;
      menu.appendChild(li);
      clearSideChatMenuRetry();
    }
  }

  function onSideChatContextMenu(ev) {
    stopSideChatMenu();
    if (disposed || !ev || ev.isTrusted !== true) return;
    var target = ev.target;
    var tab = target && target.closest ? target.closest('[data-testid^="sidechat-tab-"][role="tab"]') : null;
    if (!tab) return;
    var sessionId = sideChatSessionId(tab);
    if (!sessionId) return;
    sideChatMenuState = { tab: tab, sessionId: sessionId };
    registerSideChatMenuCloseListeners();
    // Host may mount or animate its portal menu after the contextmenu handler returns.
    // Bounded short retries keep the state until the menu is visible or the deadline expires.
    scheduleSideChatMenuRetry();
    injectSideChatMenu();
  }

  function apply() {
    if (disposed) return { rows: 0, painted: 0, matched: 0, removed: 0, skipped: 'disposed' };
    var newMainDelivery = newMainState.restoreDelivery;
    newMainState.restoreDelivery = undefined;
    var map = cfg.status || {};
    var scope = cfg.scope ? document.querySelectorAll(cfg.scope) : null;
    var rows = document.querySelectorAll('[data-session-id]');
    var stats = { rows: 0, painted: 0, matched: 0, removed: 0, unknownIds: 0, runningOnScreen: 0, waitingOnScreen: 0, cloudOnScreen: 0, cloudTracked: cloudState.size, cloudEvicted: cloudEvicted, reorder: null };
    // A11: the SAME session id can sit on two rows at once -- a pinned copy and
    // a grouped copy of one session (bucketsOf()'s own comment says a row may
    // carry more than one session node, and the reverse -- one session on more
    // than one row -- is what the pinned section produces). Each of those rows
    // must keep its own dot: a dot is painted per row, so a row the user can
    // actually see must not be left bare. The SUMMARY is a different question --
    // it answers "how many sessions are running", not "how many rows are" -- so
    // it counts each id once.
    //
    // stats.rows deliberately stays a ROW count. It is the "how much did this
    // pass touch" number, and collapsing it would hide the duplication instead
    // of reporting it.
    var seenForSummary = new Set();
    function countSummary(id, bucket) {
      if (seenForSummary.has(id)) return;
      seenForSummary.add(id);
      if (bucket === 'running') stats.runningOnScreen++;
      if (bucket === 'waiting') stats.waitingOnScreen++;
    }

    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var id = bucketsOf(row);
      if (!id) continue;
      // 红色悬停锁顶按钮：必须在"没有状态桶就 continue"【之前】挂。
      // 放在后面的话，普通会话（无 running / waiting / error 桶，也就是绝大多数
      // 会话）永远拿不到按钮，而用户要锁的恰恰就是它们。
      topLockRow(row, id);
      if (scope && !row.matches(cfg.scope)) continue;
      stats.rows++;

      var bucket = map[id];
      // The two key spaces do not overlap in practice, so the lookup order is
      // not load-bearing. What actually keeps them apart is two things, and
      // neither of them is this page script:
      //   1. cfg.status comes out of local_runtime_sessions, which only ever
      //      holds local sessions. Every id read from it has been observed to
      //      start with mvs_ (e.g. mvs_6ef1e2238f1247148f52a2b8fa149633), but
      //      that is an observation about the data, NOT a query guarantee:
      //      the main statement in status-db.mjs filters on
      //      WHERE s.archived = 0 only and has no
      //      WHERE session_id LIKE 'mvs_%' clause.
      //   2. A cloud id only enters the Map through the /^[0-9]+$/ test in
      //      onCloudEvent, and every cloud id measured is a bare digit
      //      (447993841729699). A local id therefore cannot be mistaken for a
      //      cloud one no matter what the table grows.
      // Local still stays authoritative on the lookup order, because
      // cfg.status is the source that is continuously re-polled while the
      // cloud Map is a fallback.
      var fromCloud = false;
      if (!bucket) {
        var cb = cloudState.get(id);
        if (cb) { bucket = cb; fromCloud = true; }
        // unknownIds：这一行挂着的会话 id 在【本地 cfg.status】与【cloudState】
        // 两处都答不上来，于是这一行我们什么都不画，而用户看到的是一行没有状态
        // 点的会话，分不出"没有状态"和"状态源掉线了"。这个计数以前是死字段
        // （写进 stats 却从来没有 +1 过），所以 daemon 日志里它恒为 0，一个真的
        // 对不上的 id 会被统计成"一切正常的行"。
        //
        // 判据是"两处都【查不到】"，不是"这一趟没画点"：被 showDone 挡掉的 done
        // 在 cfg.status 里【有】这个 id，它认得出、只是这一趟不画，那属于
        // stats.matched / stats.painted 已经说得更准的事，不该混进这个计数。
        else if (map[id] === undefined) stats.unknownIds++;
      }
      // The "done" bucket is opt-in: hundreds of grey dots drown the three
      // states that actually matter (teal running / violet paused / red error).
      if (bucket === 'done' && !cfg.showDone) bucket = undefined;
      // Same :scope > direct-child rule as ensureDot, and for the same reason:
      // this is the "does this row already own a dot" test that decides whether
      // a dot gets REMOVED. Descendant search let a row with no bucket delete a
      // nested row's dot, which is how one conversation's status dot silently
      // disappeared when its parent row stopped having a bucket of its own.
      var existing = row.querySelector(':scope > [' + MARK + ']');
      if (!bucket) {
        if (existing) { existing.remove(); stats.removed++; }
        // 行级提示跟着状态桶走：桶没了就把我们自己写的那句摘掉（applyRowTitle
        // 内部只摘"是我们写的"那种，宿主自带的 title 不在这里被顺手删掉）。
        applyRowTitle(row, null);
        continue;
      }
      stats.matched++;
      // 有桶：把状态语义写到【整行】。和 ensureDot 一样只在真的不同的时候写。
      applyRowTitle(row, DOT_SEMANTIC[bucket] || DOT_SEMANTIC_FALLBACK);
      if (getComputedStyle(row).position === 'static') {
        row.style.position = 'relative';
        // Remember the rows whose INLINE position WE changed, so dispose()
        // can restore exactly those and never touch the host's own value.
        touched.add(row);
      }
      var dot = ensureDot(row, bucket);
      if (dot.getAttribute('data-mmx-bucket') !== bucket) {
        dot.setAttribute('data-mmx-bucket', bucket);
        stats.painted++;
      }
      // Cloud running is counted into the SAME running total as local
      // running, because it is the same visual signal (teal bar, teal row
      // tint). Splitting them into two segments in the summary bar would
      // show the user two numbers for one state.
      //
      // A11: counted once per SESSION, not once per row. The pinned section
      // renders a copy of a session that is also in a per-project list, so the
      // same id is on two rows; tallying rows made the bar say "2 个运行中"
      // for one conversation, and made it jump every time the host happened to
      // have both copies mounted. The dots above stay per row -- a row the user
      // can see must be painted -- and stats.rows stays a row count for the
      // same reason. This gate is deliberately NOT keyed on fromCloud: a cloud
      // running row is the same green row and must land in the same number.
      countSummary(id, bucket);
      if (fromCloud) stats.cloudOnScreen++;
    }

    stats.runningSubagents = cfg.runningSubagents || 0;
    // A13 的掉线标注：daemon 在调 refresh 之前把服务器时间写在 api.__sentAt 上，
    // 这里读一次就【清掉】——不清的话，下一趟 apply（MutationObserver 或那 3s
    // 定时器都会触发它）会把同一个旧时间戳当成"刚刚刷新过"，标注就永远不出现。
    // 读不到就是没收到：lastRefreshAt 停在原地，年龄自己长上去。
    try {
      if (api.__sentAt) {
        var sent = Number(api.__sentAt);
        if (isFinite(sent) && sent > 0) lastRefreshAt = sent;
        api.__sentAt = 0;
      }
    } catch (e) { /* never break the host app */ }

    // Must run AFTER the dots are painted: the hoister keys off the bucket
    // attribute the loop above just set.
    stats.reorder = applyReorder();
    // List-level truncation restore ("更多"). Runs after reorder so the click
    // lands on the button in its final position; self-limiting -- once the
    // host expands, the button disappears and the next tick finds nothing.
    restorePinnedMore(stats);
    // The escape hatch for that memory, and the counter for a menu item whose
    // popup the host has since unmounted. Both are pure bookkeeping.
    ensurePinnedCollapse();
    reapTopmost();
    // 红色悬停锁顶的后台维持。串在【已有的】这一趟里：本模块不新增任何
    // observer / interval / rAF。串行、有预算、不与任何一次宿主写并发。
    // One apply() pass may attempt at most ONE host write across all four
    // entries, even when that write throws and releases the gate in its catch.
    hostPassDepth++;
    hostPassUsed = false;
    try {
    topLockTick();
    // 新出现的置顶项自动补到最顶。同样串在这一趟里，同样不新增任何调度。
    // 排在 topLockTick 之后：锁的维持先说话，本段在锁顶意图在场时让位。
    //
    // 一趟只解析一次能力，两段共用【同一份】已证明的 order。它们必须看到同一张
    // 快照：各自再解析一次不仅多爬一遍 fiber（每行都要沿 .return 走最多 256 层），
    // 还可能在同一趟里读到两个已经不同的 order，于是"新成员"和"开始对话"判据
    // 各自建立在不同的一份顺序上。map 是本函数开头已经算好的那份，本段不重查。
    var sharedTopmostCap = topmostAutoTopCapability();
    topmostAutoTopTick(sharedTopmostCap);
    // 已置顶的会话开始对话后浮到置顶区最顶部。三段的让位链在这里定死：
    //   锁顶维持 > 新成员补到最顶 > 活动会话上浮
    // 三者共用同一把 hostCallTake，谁在这一趟先拿到闸谁写，另两个本趟放弃，
    // 不排队、不补写。排序就是语句顺序，不另设一个仲裁器。
    //
    // 这一句与 HEAD 一字不差：上升沿（新起跑的那一项补写）不归 --no-reorder 管。
    // --no-reorder（cfg.reorder === false）关的是 applyReorder（列表内部的搬移）
    // 与【稳态上浮】这一条新特性；auto 段（新置顶补到最顶）是另一条特性，它本来
    // 就独立于 reorder 运行，HEAD 也如此。
    // 第三参：daemon 下发的活跃运行元数据（cfg.activeRunningMetadata）；undefined
    // （旧调用方没接）时保留旧宿主序语义，不 fail-closed。
    pinnedPromoteTick(sharedTopmostCap, map, cfg.activeRunningMetadata);
    // 新会话自动置顶串在已有三段之后：锁顶维持 > 新成员补到最顶 > 活动会话上浮 >
    // 新会话补进置顶区。同一趟仍受同一把 hostCallTake 约束，最多一次宿主写；
    // 前面的规则先拿闸时本段下一趟再续。
    newMainSessionsTick();
    var restoreRequested = restoreOrdinaryPinsTick(newMainDelivery);
    } finally {
      hostPassDepth--;
    }
    stats.newMainSessions = newMainSessionsReceipt();
    if (restoreRequested.length) stats.newMainSessions.restoreRequested = restoreRequested;
    if (typeof syncSuperPins === 'function') syncSuperPins(scope ? undefined : countSummary);
    syncSidebarNav();
    updateSummary(stats.runningOnScreen, stats.waitingOnScreen, stats.runningSubagents);
    updateStaleNote(Date.now() - lastRefreshAt);

    // The sidebar is virtualised, so rows are constantly created and destroyed.
    // Drop detached rows from the bookkeeping Set, otherwise a long-running
    // daemon would pin every row it ever touched in memory.
    if (touched.size > 64) {
      var live = [];
      touched.forEach(function (r) { if (r.isConnected) live.push(r); });
      // pruned = how many rows were DROPPED from the bookkeeping Set, i.e.
      // rows the virtualising sidebar had already detached. It is NOT
      // live.length, which is how many SURVIVED -- that number reads like
      // "94 DOM nodes were deleted" in the daemon log, when it is closer to
      // "94 of 600 are still around". This sweep only ever touches our own
      // Set, never the host's DOM, and the count makes that checkable.
      // Snapshot the size BEFORE clear(), or the delta is always 0.
      stats.pruned = touched.size - live.length;
      touched.clear();
      for (var t2 = 0; t2 < live.length; t2++) touched.add(live[t2]);
    }
    return stats;
  }

  // ---------- debounce ----------
  // The disposed flag is checked by BOTH apply() and scheduleApply(). Without
  // it, a requestAnimationFrame that the MutationObserver already queued before
  // dispose() fires AFTER the cleanup and repaints every dot, leaving a frozen
  // set of orphans behind (observed live: dispose reported removed:80 while 80
  // dots were still in the DOM).
  var disposed = false;
  var rafId = 0;
  var pending = false;
  function scheduleApply() {
    if (disposed || pending) return;
    pending = true;
    rafId = requestAnimationFrame(function () {
      pending = false;
      rafId = 0;
      if (disposed) return;
      try {
        apply();
        // The guard runs alongside the paint pass so an app-driven expansion is
        // reverted on the very same frame React produced it.
        try { api.enforceNoAutoExpand(); } catch (e) { /* never break the host app */ }
      } catch (e) { /* never break the host app */ }
    });
  }

  // Same-frame expansion guard. The rAF path above is one frame too late for a
  // specific case the user sees: on a 本地<->云端 view switch the host re-addmits
  // the pinned rows with the caret ALREADY expanded, so the expanded layout
  // paints for 1-2 frames before our rAF folds it (measured 2026-10-02:
  // scrollHeight 392 visible for exactly 2 frames, then back to 270 -- the
  // "多出来又折叠" flicker). MutationObserver callbacks, unlike rAF, run as a
  // MICROTASK before the browser paints that frame, so folding from inside the
  // observer callback -- synchronously, not via scheduleApply -- reverts the
  // expansion before it ever reaches the screen.
  //
  // Why a SECOND observer instead of folding inside scheduleApply: the rAF
  // indirection is exactly what costs the frame. And why attribute:true on the
  // whole subtree: the caret's expansion marker is a class change
  // ('-rotate-90' removed), i.e. an ATTRIBUTE mutation, not childList -- the
  // observer above never even fires for it.
  var expandGuardObserver = new MutationObserver(function (muts) {
    if (disposed) return;
    if (!cfg.collapseOnStart) return;
    // Only class mutations on caret-ish nodes can mean expansion.
    for (var i = 0; i < muts.length; i++) {
      var m = muts[i];
      if (m.type !== 'attributes' || m.attributeName !== 'class') continue;
      var t = m.target;
      if (!t || !t.getAttribute || String(t.getAttribute('class') || '').indexOf('transition-transform') < 0) continue;
      // A caret's class just changed and it is expanded now: fold it back
      // synchronously, before this frame paints. The row's own caret click is
      // the same button the rAF guard uses, so semantics are identical.
      var row = t.closest ? t.closest('[data-session-id]') : null;
      if (!row) continue;
      if (!isExpanded(row)) continue;
      if (row.getBoundingClientRect().height <= 40) continue; // already collapsed
      clickCaret(row);
      break; // one per callback; the next mutation (if any) re-enters
    }
  });
  expandGuardObserver.observe(mount, {
    childList: false,
    subtree: true,
    attributes: true,
    attributeFilter: ['class'],
  });

  var observer = new MutationObserver(scheduleApply);
  observer.observe(mount, {
    childList: true,
    subtree: true,
    characterData: false,
  });

  sideChatMenuObserver = new MutationObserver(function () {
    if (!sideChatMenuState) return;
    // Host redraw may replace the menu or its injected item; cleanup + retry keeps state bounded.
    injectSideChatMenu();
  });
  sideChatMenuObserver.observe(mount, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'aria-hidden'],
  });

  // Subscribe to the host event bus BEFORE the first apply() below, so the
  // very first paint already sees the cloud sessions that are running. A
  // missing store is not an error: subscribeCloud reports it and returns.
  var cloudSub = subscribeCloud();

  // ---------------------------------------------------------------------
  // "Never expand, at all" guard.
  //
  // Verified against the real app: MiniMax Code expands a pinned session when
  //   (a) it gains a running child, with no user action, and
  //   (b) the user clicks the row / the title / the caret.
  // The user has stated repeatedly that NO expansion is ever wanted, so there
  // is no exemption for "the user asked for it": every expansion is reverted.
  // Escape hatch: start the daemon with --no-collapse.
  // ---------------------------------------------------------------------
  function caretOf(el) {
    return el.querySelector('[class*="transition-transform"]');
  }
  function isExpanded(el) {
    var c = caretOf(el);
    if (!c) return false;
    return String(c.getAttribute('class') || '').indexOf('-rotate-90') < 0;
  }
  function clickCaret(el) {
    var c = caretOf(el);
    if (!c) return false;
    var btn = c.closest('button,[role="button"]') || c.parentElement;
    if (!btn || typeof btn.click !== 'function') return false;
    btn.click();
    return true;
  }

  function enforceNoAutoExpand() {
    if (!cfg.collapseOnStart) return { collapsed: 0, skipped: 'disabled' };
    var sec = document.querySelector('[data-pinned-section]');
    if (!sec) return { collapsed: 0, reason: 'no-pinned-section' };
    var rows = sec.querySelectorAll('[data-session-id]');
    var collapsed = 0;
    for (var i = 0; i < rows.length; i++) {
      var el = rows[i];
      if (!caretOf(el)) continue;
      if (!isExpanded(el)) continue;
      if (el.getBoundingClientRect().height <= 40) continue; // already collapsed
      if (clickCaret(el)) collapsed++;
    }
    return { collapsed: collapsed };
  }

  // ---------------------------------------------------------------------
  // Pinned-section truncation memory ("更多" sticky expand).
  //
  // Host behaviour, measured on the live app (2026-10-03): the pinned list
  // truncates to ~6 rows plus a "更多" button, and every 本地<->云端 view
  // switch REMOUNTS the local list, resetting the expansion the user chose.
  // When expanded the host renders NO collapse control at all (the button
  // disappears from the DOM), so after a switch the user must re-click 更多
  // every single time -- the exact "所有 session 自动收缩起来了" report.
  //
  // Fix: remember the user's REAL click (isTrusted only -- the synthetic
  // restore click below has isTrusted=false and cannot feed back), persist it
  // in localStorage so it survives daemon re-injection and app restarts, and
  // after any remount puts the truncation button back, click it once on their
  // behalf. Orthogonal to the row-caret guard above: that one folds INLINE
  // subtask previews; this one restores the LIST-LEVEL truncation.
  // ---------------------------------------------------------------------
  var PINNED_MORE_KEY = 'mmxStatusPinnedMore';
  // The literals the host can actually put on that button, read out of the
  // app.asar locale bundles on 2026-10-03:
  //   sidebar.more          -> "更多" / "More"      <- rendered by the pinned
  //   section on this build (asar@316733300, the button's only child is
  //   <span>{t('sidebar.more')}</span>)
  //   sidebar.pinned_show_more -> "展开其余 {{count}} 项" / "Show {{count}} more"
  //   sidebar.pinned_show_less -> "收起" / "Show less"
  // The last two keys are present in the locale bundles but referenced nowhere
  // in this build's code, so the first form is what a user sees today and the
  // other two are matched as well -- by their exact rendered shape (a count is
  // part of the string), never by a loose "contains".
  var PINNED_MORE_EXPAND = ['更多', 'More'];
  var PINNED_MORE_COLLAPSE = ['收起', 'Show less'];
  var PINNED_MORE_EXPAND_COUNT = [/^展开其余\s*\d+\s*项$/, /^Show\s+\d+\s+more$/];
  var PINNED_LESS_ID = 'mmx-pinned-collapse';
  var pinnedMoreState = { want: null, restored: 0, escapes: 0 };
  try {
    var storedWant = localStorage.getItem(PINNED_MORE_KEY);
    pinnedMoreState.want = storedWant === '1' ? true : (storedWant === '0' ? false : null);
  } catch (e) { /* storage unavailable -> memory-only mode */ }

  function rememberPinnedMore(want) {
    pinnedMoreState.want = want;
    try { localStorage.setItem(PINNED_MORE_KEY, want ? '1' : '0'); } catch (e) {}
  }

  // The truncation button lives INSIDE [data-pinned-section] and ONLY there.
  // Measured on the live app (2026-10-03): truncated state = 6 rows in the DOM
  // (hidden rows are UNMOUNTED, not clipped) + a visible 更多 button inside
  // the section; expanded state = the section holds NO such button at all.
  // A parent-wrapper fallback was tried and caused a click loop: the wrapper
  // also contains the project groups' OWN 更多 buttons (identical markup,
  // DIV.space-y-px -> DIV.grid), so with the section expanded the fallback
  // found a foreign button and clicked it ~2x/s for as long as the DOM
  // churned. Scope is therefore strictly sec.querySelectorAll -- anything
  // outside the section is never ours to click or remember.
  //
  // Text alone is not enough either, and this is a real defect, not a
  // hypothetical: a pinned session whose TITLE is 更多 renders a button whose
  // textContent is exactly 更多 inside that very section, so the old loop
  // matched the session's own button and clicked it. Two structural rules from
  // the host's own markup (asar@316733013) close that:
  //   - the truncation button is a DIRECT child of the pinned list container,
  //     the same container that holds the rows;
  //   - a session row is never a child of that container, it is a sibling of
  //     the button, so any button inside a [data-session-id] subtree is out.
  // One classifier, used by BOTH the restore path and the click-memory path.
  // They used to disagree: the restore looked buttons up structurally while the
  // memory compared raw text, so a trusted click on 「展开其余 23 项」 (which the
  // restore does act on) never wrote the memory, and a click on a session row
  // whose title happens to be 「更多」 could. Anything the restore is willing to
  // click, the memory must recognise, and vice versa.
  //
  // Returns 'expand' | 'collapse' | null.
  function classifyPinnedButton(b) {
    if (!b) return null;
    // A session row's own controls are never the list's control, whatever they
    // are called. This is the row titled 「更多」 case.
    if (b.closest && b.closest('[data-session-id]')) return null;
    var p = b.parentElement;
    if (!p || !p.children) return null;
    // The truncation control is a direct child of the container that also holds
    // the rows (asar@316733013), which no button inside a row or inside the
    // section header can be.
    var rowsHere = 0;
    for (var c = 0; c < p.children.length; c++) {
      var k = p.children[c];
      if ((k.hasAttribute && (k.hasAttribute('data-session-id') || k.hasAttribute('data-pinned-item-id'))) ||
          (k.querySelector && k.querySelector('[data-session-id]'))) rowsHere++;
    }
    if (!rowsHere) return null;
    var t = (b.textContent || '').trim();
    if (PINNED_MORE_EXPAND.indexOf(t) >= 0) return 'expand';
    for (var e = 0; e < PINNED_MORE_EXPAND_COUNT.length; e++) {
      if (PINNED_MORE_EXPAND_COUNT[e].test(t)) return 'expand';
    }
    if (PINNED_MORE_COLLAPSE.indexOf(t) >= 0) return 'collapse';
    return null;
  }

  function pinnedTruncButton() {
    var sec = document.querySelector('[data-pinned-section]');
    if (!sec) return null;
    var btns = sec.querySelectorAll('button,[role="button"]');
    for (var i = 0; i < btns.length; i++) {
      var kind = classifyPinnedButton(btns[i]);
      if (kind) return { btn: btns[i], kind: kind };
    }
    return null;
  }

  // ---- escape hatch for the expansion memory ----
  // The memory is what stops every 本地<->云端 view switch from folding the
  // pinned list back to 6 rows, but it is a one-way switch: the host renders
  // the truncation button only while it is collapsed (asar@316733400, the
  // button is behind ec && !eo) and the section's only setter call is el(!0)
  // (@316733350). There is no collapse control while expanded, no el(false) call
  // site, and a useState setter is not reachable from a fiber, so the host
  // offers no way back and the user would be stuck with our ratchet.
  //
  // What is offered here is the honest half of it: a small control that clears
  // THIS TOOL's memory (one localStorage key) and says plainly that the list
  // currently on screen is the host's to fold, which happens on the next list
  // remount. It never hides or collapses a single host row: faking a collapse
  // by hiding real session rows would be a lie about the data.
  function ensurePinnedCollapse() {
    var sec = document.querySelector('[data-pinned-section]');
    if (!sec) return null;
    var existing = document.getElementById(PINNED_LESS_ID);
    var wanted = pinnedMoreState.want === true && !pinnedTruncButton();
    if (!wanted) { if (existing) existing.remove(); return null; }
    if (existing && existing.parentElement === sec) return existing;
    if (existing) existing.remove();
    var btn = document.createElement('button');
    btn.id = PINNED_LESS_ID;
    btn.type = 'button';
    btn.setAttribute('data-mmx-pinned-collapse', '1');
    btn.setAttribute('aria-label', '收起置顶列表');
    btn.textContent = '收起置顶';
    btn.title = '停止 mmx-status 记住展开状态；当前已展开的列表由宿主在下一次重挂（切换本地/云端）时自行收起。';
    btn.style.cssText = 'display:flex;align-items:center;height:23px;margin:0 0 3px 6px;padding:0 9px;' +
      'border:0;border-radius:7px;font-size:11px;font-weight:600;cursor:pointer;';
    btn.addEventListener('click', onPinnedCollapseClick);
    // Keep the collapse control below the ordinary pinned header.
    sec.insertBefore(btn, sec.children[1] || null);
    return btn;
  }

  function onPinnedCollapseClick(ev) {
    if (!ev || !ev.isTrusted) return;
    var b = ev.target && ev.target.closest ? ev.target.closest('#' + PINNED_LESS_ID) : null;
    if (!b) return;
    rememberPinnedMore(false);
    pinnedMoreState.escapes++;
    b.remove();
  }

  // ---------------------------------------------------------------------
  // "Pin to top" (到最顶) on a session row's context menu.
  //
  // What the host actually provides, read out of app.asar on 2026-10-03. Raw
  // asar byte offsets, so they can be re-checked without guessing:
  //
  //  @316963124 / @317072055
  //      onPinSession: (e,t) => void u.handlePinSession(e,t)
  //      That is the prop every row component receives, and it is a TWO
  //      argument wrapper. Calling it as (id, true, 0) silently drops the 0,
  //      and the host then appends the session to the END of the pinned order.
  //      So the props path cannot express "to the top" and is NEVER called from
  //      here -- not as a fallback, not as a second try.
  //
  //  @317043972
  //      {handlePinSession: rW, ...} = function (e) { ... return {
  //        handlePinSession: useCallback(async (e, l, c) => { ... }) } }({...})
  //  @317045053
  //      ... let p = (0,es.xs)(n,{type:"session",id:e}, l, c); p !== n && s(p,t);
  //      ... await eU.f.pinSession(e, l, l ? c : void 0, t);
  //      deps: [i, n, t, r, a, o, s]     (7 entries)
  //      This is the real three argument entry point. c is the insert index: it
  //      is applied optimistically (es.xs filters the item out of the order and
  //      re-inserts it at the clamped index) AND persisted
  //      (pinSession(id, pinned, index)). An undefined index appends; 0 goes to
  //      the very front. The host's own drag to reorder calls exactly this with
  //      an index it computed itself: @316954070  u.handlePinSession(p,!0,e).
  //
  //  It lives in the sidebar container's hook chain, not in any prop, so it is
  //  read from ancestor fibers' memoizedState. The selector is deliberately
  //  exact -- [fn, deps] with 7 deps, fn.length === 3, and a source mentioning
  //  both .pinSession and .getSessionInfo. A sibling sidebar callback is also
  //  arity 3 but has 6 deps and no getSessionInfo, so it cannot match, and
  //  handlePinAgent (same arity, same .pinSession-shaped call) is rejected by
  //  both the dep count and the getSessionInfo marker.
  //
  //  FAIL CLOSED, always. No reachable hook, more than one match, a read-only
  //  session or a cloud session all mean the item is injected DISABLED with the
  //  reason written on it. There is no other route: no props callback, no
  //  action registry, no backend fetch, no token, and above all no "presentation
  //  only" pin. Reordering rows ourselves would be exactly that last thing, and
  //  it is not authorised.
  // ---------------------------------------------------------------------
  var TOPMOST_LABEL = '到最顶';
  var TOPMOST_ATTR = 'data-mmx-topmost';
  // 「永久置顶到最顶」· 同一个右键菜单里的第二个入口，也是持续锁顶机器在菜单
  // 侧的唯一入口。刻意【不】复用红色悬停按钮那条 onTopLockActivate：那条路径
  // 要求传入的节点就是那颗按钮本身（它校验 btn.getAttribute(TOPLOCK_ID_ATTR)），
  // 而菜单项挂在会话行右侧的浮层里，宿主从来没有给那一行挂过按钮——行内适配器
  // 认不出 strip/title 时（见锁模块的 TOPLOCK_SITES 与 anchorRefused 计数），
  // 这一项就是用户唯一能拿到的入口。
  //
  // 但状态机仍然只有【一套】：意图只有 localStorage[mmxStatusTopLockV1] 一处、
  // 预算只有 topLockRuntime 一处、写宿主只有 topLockCall 那一个三参调用、闸
  // 只有 hostCallTake 一个。下面两条入口共用 topLockArmIntent，不各写一份。
  var TOPLOCKMENU_LABEL = '永久置顶到最顶';
  var TOPLOCKMENU_ATTR = 'data-mmx-toplock-menu';
  // 禁用理由是这一项自己的话术，与「到最顶」那句区分开：同一台机器上"不能置
  // 顶"和"不能锁顶"对用户是两件事，说同一句话会让用户以为点错了地方。机器码
  // 仍然只留在 api.topLock().reason 里。
  //
  // 这一份文案住在到最顶 这一块里，是因为菜单项是它渲染的：两个模块在离线套件
  // 里是各自切出来编译的，跨块调用会让其中一个切片编不过。
  var TOPLOCKMENU_REASON_TEXT = {
    'no-handle-pin-session': '当前宿主版本不支持锁顶',
    'ambiguous-handle-pin-session': '宿主置顶回调不唯一，已停用',
    'unproven-fiber-tree': '无法确认宿主当前渲染树，已停用',
    'no-fiber-root': '无法确认宿主当前渲染树，已停用',
    'readonly-session': '该会话只读，无法锁顶',
    'readonly-probe-threw': '只读判定失败，已停用',
    'cloud-not-provable': '云端会话暂不支持锁顶',
    'no-session-row': '未找到会话行',
    'cap-mismatch': '会话身份与解析结果不一致，已停用',
  };
  function topLockMenuReasonText(reason) {
    var r = String(reason || '');
    if (TOPLOCKMENU_REASON_TEXT[r]) return TOPLOCKMENU_REASON_TEXT[r];
    if (r.indexOf('source-not-local:') === 0) return '非本地视图，暂不支持锁顶';
    return '当前宿主版本不支持锁顶';
  }
  // Both walks are bounded. The fiber walk is NOT a handful of hops: measured
  // 2026-10-05 on this host, walking up from a session row to the HostRoot
  // takes 176~186 levels, so the previous cap of 40 could never reach the root
  // and every read failed with no-fiber-root. 256 leaves headroom over the
  // measured worst case and is still finite if the host ever re-shapes. The
  // hook chain is a few hundred entries per level, hence 1500.
  var TOPMOST_MAX_ANCESTORS = 256;
  var TOPMOST_MAX_HOOKS = 1500;
  // The row's menu dropdown lives inside the row, so finding it takes a walk
  // DOWN the row's own subtree. Both bounds are far above the real shape (a row
  // subtree is tens of fibers) and still finite.
  var TOPMOST_MAX_MENU_DEPTH = 12;
  var TOPMOST_MAX_MENU_NODES = 400;
  var topmostState = {
    injected: 0, clicks: 0, calls: 0, noops: 0, blocked: 0, busy: false,
    lastReason: '', lastSessionId: '', lastSource: '', lastClose: '',
    ticket: null,
    // The second menu item's own count, so an operator can tell "the entry was
    // never injected" from "it was injected and the click did nothing". The
    // counter is about OUR node; the lock's own state is in api.topLock().
    lockInjected: 0,
  };
  var topmostNode = null;
  var topmostTimers = [];
  // Bumped whenever a right click starts a new chain, and once more on dispose.
  // Every attempt compares its own snapshot against this before doing anything
  // else, which is what makes a superseded chain inert -- see onContextMenu.
  var topmostGeneration = 0;
  // ---- 探测窗口（2026-10-05 真机零注入的修复）--------------------------
  // 真机上什么都没注进去，根因不是 class 改名、不是 owner 判定、也不是 fiber
  // 预算，而是【探测窗口只有 ~16ms】：3 次尝试、固定 8ms 一步，而宿主是【首次
  // 右击才懒挂】这一行的 portal，挂载晚于那 16ms。事后反证过 sameOwner:true，
  // 所以归属门是对的，一个字都不许放松。
  //
  // 窗口靠两件互相独立的事一起撑开，任何一件单独失效另一件都还在：
  //   1) 事件：观察器。弹层挂载本身就是一次 DOM 变更，观察器在【同一个微任务】
  //      里就能把项放进去，所以用户看不见"菜单先出来、我们的项后补"的中间态。
  //   2) 时间：重试表。逐级拉长而不是固定 8ms，累计 ~836ms。宿主没有
  //      MutationObserver（或者观察器被别的代码换掉）时，这条路自己就能用。
  //
  // 两道上限都是硬的，任何一条先到就收工：重试表跑完（TOPMOST_RETRY_DELAYS
  // 用尽）、nudge 次数用尽（TOPMOST_MAX_NUDGES）、或者钟过了
  // TOPMOST_WATCH_DEADLINE。见 stopTopmostWatch。
  var TOPMOST_RETRY_DELAYS = [0, 16, 50, 120, 250, 400];
  var TOPMOST_WATCH_DEADLINE = 2000;
  // nudge 不消耗重试预算（它就是那一拍该做的事），所以观察器必须有【自己的】
  // 上限：一个不停重绘的页面，否则能在时限内把探测叫醒无穷多次。
  var TOPMOST_MAX_NUDGES = 24;
  // 全局只有【一个】观察器。永远不是数组：不是列表就意味着不会有第二个漏在
  // 外面，任何一次新的右击都必须先拆掉上一个。
  var topmostWatch = null;
  // ONE inflight gate shared by BOTH host-writing entry points: the 「到最顶」
  // menu item and the 红色悬停锁顶 button. The reason it has to be one gate and
  // not two is in the host itself: handlePinSession optimistically rebuilds the
  // pinned order from the array its closure captured, then persists it. Two
  // overlapping calls therefore make the second one persist an order derived
  // from the first one's pre-update snapshot, and the list silently loses a
  // position. Both entries take this gate; neither has a private busy flag.
  // topmostState.busy stays where it is because api.topmost().busy is a public
  // read-only field and several offline assertions read it directly.
  // The inflight gate lives on OUR window, not on this closure.
  //
  // A per-bootstrap local var was a real defect: previous.dispose() tears down the
  // old instance's nodes and listeners, but the call it already put in flight is
  // still out there. A fresh instance then starts with held=false and can put a
  // SECOND call in flight while the first is unresolved -- and the host's
  // handlePinSession persists an order built from its closure's pre-update
  // snapshot, so the two overwrite each other.
  //
  // Handoff rules, all of them load-bearing:
  //   - the ticket is OPAQUE and unique; nothing outside this module can forge
  //     or guess it;
  //   - a settle may ONLY clear its OWN ticket, never force-clear whatever is
  //     in flight now;
  //   - dispose() stops maintenance but never forgets an in-flight call.
  var TOPLOCK_GATE_KEY = '__mmxStatusHostGateV1';
  var TOPLOCK_RUNTIME_KEY = '__mmxStatusTopLockRuntimeV1';
  // Presentation state lives on its OWN slot, deliberately separate from the
  // maintenance runtime. A window that cannot persist the runtime must fail
  // closed for BACKGROUND MAINTENANCE; it must not also take the stylesheet
  // down with it, because a lost reserve rule is a layout problem, not a
  // correctness one, and it would make a presentational failure look like the
  // gate had failed.
  var TOPLOCK_CSS_KEY = '__mmxStatusTopLockCssV1';
  // The gate is ONE object living on OUR window, so two bootstrap instances
  // (a daemon refresh is exactly that) cannot both believe the host is idle.
  //
  // A ticket is a per-call OBJECT IDENTITY, not a string. The r2 version minted
  // 'mmx-toplock-<seq>', which was guessable from the window alone -- anyone
  // holding the previous ticket's value could free the gate. Identity cannot
  // be derived from anything: only the object that took the gate can release
  // it, and only by reference equality.
  //
  // SCOPE, stated honestly: this is IDENTITY ISOLATION BETWEEN OUR OWN INSTANCES,
  // not a security or authentication boundary. Anything that can execute script
  // in this window can also overwrite window[TOPLOCK_GATE_KEY] wholesale. We do
  // not model hostile same-origin code and we make no claim about it.
  function newGate() { return { ticket: null }; }
  // Returns the SHARED gate object, or null when it cannot be proven shared.
  //
  // r2 assigned and then RETURNED the local object even when the assignment
  // silently failed (non-writable slot) or threw (frozen window). Every caller
  // then worked on a private throwaway object: two takes both minted ticket 1,
  // busy() read false, and the gate failed OPEN. Here the assignment is only
  // accepted if the window really reads back the very same object, so an
  // unpersistable slot yields null -- and a null gate means NO host write.
  function hostGateState() {
    var g = window[TOPLOCK_GATE_KEY];
    if (g && typeof g === 'object') return g;
    var fresh = newGate();
    try {
      window[TOPLOCK_GATE_KEY] = fresh;
    } catch (e) {
      return null;                      // frozen / exotic window: fail closed
    }
    // Proof of sharing. If the slot did not take, or something else is sitting
    // there, we do NOT get a private gate -- we get no gate.
    if (window[TOPLOCK_GATE_KEY] !== fresh) return null;
    return fresh;
  }
  function hostCallBusy() {
    var g = hostGateState();
    return !!(g && g.ticket);
  }
  // Returns this call's ticket object, or null when the gate is unavailable or
  // somebody else already holds it. Null must mean ZERO host writes, so every
  // caller has to treat it as a refusal, not as "try again".
  // A host promise that never settles must not hold the shared gate forever.
  // Same order of magnitude as STALE_AFTER_MS so one refused refresh cannot
  // lock every entry out permanently.
  var HOST_CALL_TIMEOUT_MS = 15000;
  // One apply() pass may attempt at most ONE host write, even when that write
  // throws synchronously and releases the gate in its catch. Reset at pass start.
  var hostPassDepth = 0;
  var hostPassUsed = false;
  function hostCallTake() { return hostCallTakeTimed(null); }
  function hostCallTakeTimed(onTimeout) {
    var g = hostGateState();
    if (!g) return null;
    if (g.ticket) return null;
    if (hostPassDepth > 0 && hostPassUsed) return null;
    var ticket = {};
    g.ticket = ticket;
    // The ticket has to be VISIBLE on the shared object, or the write it
    // authorises would be unserialisable to the rest of the module.
    if (g.ticket !== ticket) { g.ticket = null; return null; }
    if (hostPassDepth > 0) hostPassUsed = true;
    ticket.timer = typeof window.setTimeout === 'function' ? window.setTimeout(function () {
      ticket.timer = 0;
      if (g.ticket !== ticket) return;
      if (typeof onTimeout === 'function') {
        try { onTimeout(); } catch (e) { /* never break the host app */ }
      }
      if (g.ticket === ticket) g.ticket = null;
    }, HOST_CALL_TIMEOUT_MS) : 0;
    return ticket;
  }
  // Releases only its OWN ticket, by identity. A late settle from a superseded
  // or timed-out call can therefore never free the gate a newer call is
  // holding; false means this ticket no longer owns the gate, so callers must
  // not touch their state from that late settle. An unavailable gate is a
  // no-op, never a throw: this runs from a Promise callback where throwing
  // would surface as an unhandled rejection.
  function hostCallRelease(ticket) {
    if (!ticket) return false;
    if (ticket.timer) {
      try { window.clearTimeout(ticket.timer); } catch (e) { /* ignore */ }
      ticket.timer = 0;
    }
    var g = hostGateState();
    if (!g) return false;
    if (g.ticket !== ticket) return false;
    g.ticket = null;
    return true;
  }
  // The maintenance budget and the "do not auto-retry this target" marks have to
  // survive a re-injection too. Otherwise every daemon refresh hands the user a
  // fresh 3 attempts and the "no automatic retry" promise is a lie.
  //
  // Same fail-closed rule as the gate: a runtime that cannot be persisted must
  // NOT be handed back as a private throwaway, because a throwaway budget is
  // refilled from scratch on every re-injection -- which is precisely the lie
  // this runtime exists to prevent. Null means "no background maintenance".
  function topLockRuntime() {
    var r = window[TOPLOCK_RUNTIME_KEY];
    if (r && typeof r === 'object') return r;
    var fresh = { owner: '', budget: 0, reason: '' };
    try {
      window[TOPLOCK_RUNTIME_KEY] = fresh;
    } catch (e) {
      return null;                      // fail closed
    }
    if (window[TOPLOCK_RUNTIME_KEY] !== fresh) return null;
    return fresh;
  }
  // The keyed CSS rule registry. A PRIVATE fallback is acceptable here and is
  // used deliberately: the registry only decides what text the sheet should
  // contain, and losing it costs a rebuild of a presentation detail, never a
  // host write and never a correctness decision. That is the whole reason it
  // may fall back where hostGateState/topLockRuntime must refuse.
  //
  // The r3 shape was a three-way no-op of the form
  //   return window[KEY] === fresh ? fresh : fresh;
  // which pretended to check the window and could never return anything but
  // the local object. It said "we verified" while verifying nothing -- and it
  // hid a real bug: the local object was rebuilt on EVERY call, so with an
  // unwritable slot each call received a brand new empty rule set, the rules
  // the layout key had just written went into a throwaway, and the stylesheet
  // came out EMPTY. Silently, on exactly the window that could not persist
  // anything.
  //
  // r4: the private fallback is cached in a module-local, so within one
  // instance every call sees the same registry and the sheet really does get
  // its rules. The "did the window keep it" question is answered once, by the
  // existence check above, and its answer only decides whether a SECOND
  // instance shares the cache. The gate and the runtime keep refusing instead:
  // their state decides whether we write to the host at all, which is not a
  // presentation detail.
  var topLockCssPrivateReg = null;
  function topLockCssRegistry() {
    var c = window[TOPLOCK_CSS_KEY];
    if (c && typeof c === 'object' && c.rules && typeof c.rules === 'object') return c;
    if (!topLockCssPrivateReg) topLockCssPrivateReg = { rules: {} };
    try { window[TOPLOCK_CSS_KEY] = topLockCssPrivateReg; } catch (e) { /* private by design */ }
    return topLockCssPrivateReg;
  }
  // Cross-entry coupling between the two entry points, held HERE so that this
  // whole 到最顶 block stays self-contained (the offline suites slice it out on
  // its own and must keep compiling). The lock module writes the current intent
  // into it; nothing here writes back.
  var topmostLockView = { id: '', phase: 'idle' };
  // While a lock intent exists, 「到最顶」 is disabled for every OTHER row. The
  // reason is not tidiness: the pinned order is a single ordered list, so two
  // competing intents would overwrite each other and neither could ever prove
  // its own outcome. The red button still replaces the target -- that is what
  // replacing means -- it is only this second entry point that steps aside.
  function topLockBlocksTopmost(cap, id) {
    var locked = topmostLockView.id;
    if (!locked) return cap;
    if (locked === id) return cap;
    return { available: false, reason: 'toplock-other', id: id };
  }

  // ---------------------------------------------------------------------
  // 锁顶在场时，正确器的落点（用户 2026-10-24 新规则：锁顶保持第一，新对话紧跟其后）
  //
  // 一条判据，两个纠正器共用：
  //   没有锁顶意图              -> { slot: 0, lock: '' }    置顶区最顶（原语义不变）
  //   锁顶【已证实】在 raw[0]  -> { slot: 1, lock: id }    锁保持第一，目标紧跟其后
  //   锁顶在场但证不出 raw[0]  -> { blocked: reason }       一次宿主写都不发生
  //
  // "证实"的意思只有一条：这一趟【自己的】cap.order（fiber 树、唯一七依赖 hook、
  // source === 'local'、只读探针都已经在 topmostCapability 里证过）把锁顶 id 放在
  // RAW 下标 0。RAW 是因为宿主那个插入下标本来就是 RAW 下标：order 里可能混着非
  // 会话行，而本模块比较的那份 ids 只含会话行，两者的下标不是一回事。
  //
  // 其余一切（锁顶失踪、不在 0、source 未知/不匹配、视图证不出来）都不是"猜 0 或 1"
  // 的许可，是拒绝：证不出来就让位，绝不写到猜出来的位置上。
  function topmostLockSlot(cap) {
    var locked = topmostLockView.id;
    if (!locked) return { slot: 0, lock: '' };
    // 证不出来时也把 slot / lock 填成"无锁"的样子：blocked 才是那一位真正读的
    // 标志，数字槽位只是不让待办的前提比较拿到 undefined。
    if (!cap || !cap.order || !isArray(cap.order)) return { slot: 0, lock: '', blocked: 'view-unstable' };
    if (cap.source !== 'local') return { slot: 0, lock: '', blocked: 'source-not-local' };
    if (!topmostAutoTopId(locked)) return { slot: 0, lock: '', blocked: 'not-local-id' };
    var at = -1;
    for (var i = 0; i < cap.order.length; i++) {
      var it = cap.order[i];
      if (it && it.type === 'session' && String(it.id) === locked) { at = i; break; }
    }
    if (at < 0) return { slot: 0, lock: '', blocked: 'order-missing-id' };
    if (at !== 0) return { slot: 0, lock: '', blocked: 'lock-not-at-top' };
    return { slot: 1, lock: locked };
  }

  // 所有槽位一律用宿主 RAW 下标（宿主那个插入下标就是 RAW 下标）。order 里的
  // 非 session 前缀（如分组行）原地保留：置顶区最顶的 RAW 槽位 = 前缀长度。
  function topmostBaseSlot(cap) {
    if (!cap || !cap.order || !isArray(cap.order)) return 0;
    var i = 0;
    while (i < cap.order.length) {
      var it = cap.order[i];
      if (it && it.type === 'session') break;
      i++;
    }
    return i;
  }

  // 目标是不是已经在【它该落的那一位】上。RAW 坐标，所有纠正器共用。
  function topmostAtSlot(cap, ids, id, slot) {
    return steadyRawIndex(cap, id) === slot;
  }

  // 刚落位的新主会话占住基准槽（无锁 raw[前缀长度]，有锁 raw[前缀长度+1]），
  // 别的纠正器不得把它顶下去：运行中会话上浮、新置顶补位遇到它都往后让一位。
  // 只在它仍在本趟置顶顺序里时生效；用户取消置顶后自然失效。
  function newMainTopId(cap, ids, lockSlot) {
    if (typeof newMainState === 'undefined' || !newMainState || !newMainState.priorityId) return '';
    var want = newMainState.priorityId;
    var slot = topmostBaseSlot(cap) + (lockSlot.lock === want ? 0 : lockSlot.slot);
    return topmostAtSlot(cap, ids, want, slot) ? want : '';
  }

  function topmostTargetSlot(cap, ids, id, lockSlot) {
    var slot = topmostBaseSlot(cap) + lockSlot.slot;
    var topId = newMainTopId(cap, ids, lockSlot);
    if (!topId || topId === lockSlot.lock || id === topId) return slot;
    return slot + 1;
  }

  // ---------------------------------------------------------------------
  // 新出现的置顶项自动补到最顶
  //
  // 用户 2026-10-05 反馈：新建会话点宿主自己的「置顶」后，它落在置顶区【最底
  // 部】。原因在宿主那一侧：行组件收到的那条两参 props 包装把第三参丢了（见本
  // 块开头那段从 asar 读出来的事实），backend 于是 clampInsertIndex(undefined,
  // max) 追加到末尾。本段只做一件事：当【已经证明】的 pinned 顺序发生变化、
  // 且这次新出现的那一项不在下标 0 时，给它补一次 handlePinSession(id,true,0)。
  //
  // 判据是【成员】而不是【下标】，这是本段最重要的一条决定。
  //   下标变了有两种来源，而它们必须被区别对待：
  //     1. 用户自己把 B 拖到最顶：此时 A 的下标确实从 0 变成了 1。这是一次真
  //        实操作，我们非但不该纠正，还必须让开；
  //     2. 我们自己写的「到最顶」：原首位被顶下去，下标同样变了。若照"被顶下
  //        去就补一次"处理，下一拍就会把刚到最顶的那一项顶回去，等于自己撤销
  //        用户刚点的菜单。
  //   只有"上一份可信顺序里没有、这一份里有"的成员才是宿主新放进来的那种。
  //   所以 24.8 与 24.8b 断言的是【什么都不做】，而不是"也补一次"。
  //
  // 三条硬边界，任何一条不成立就一次宿主写都不发生：
  //   1. 顺序必须来自 topmostCapability —— 也就是 looksLikeHandlePin 认出的那
  //      唯一一个七依赖 / arity 3 / 字符串判据的宿主 hook，且 source 是 local。
  //      拿不到就是拿不到：记 unproven，【保留上一份基线】，不猜、不写。
  //   2. 目标 id 自己要过宿主的只读探针 cap.probe。见证行的只读结论不能借给
  //      别的 id（这正是 r3 的 w7/w8 两条缺陷的教训）。
  //   3. 走 hostCallTake 那个共享闸，与「到最顶」菜单项、红色锁顶按钮同一条。
  // 预算独立于 TOPLOCK_MAX_MAINT，而且像 topLockRuntime 一样住在 window 上：
  // 一次重新注入不能顺手把用户的三次补写变成又三次。
  // 稳定两趟才认这次顺序：宿主自己还在往 order 里灌数据时（冷启动的头几帧）
  // 一份只出现过一帧的顺序不能当"上一次顺序"，否则首次加载就会把刚出现的第二
  // 项顶到最顶。首趟永远没有基线，所以首趟永远不写。
  var TOPMOST_AUTOTOP_KEY = '__mmxStatusAutoTopV1';
  var TOPMOST_AUTOTOP_MAX = 3;
  // 见证行最多看这么多个：混合视图里第一行可能是云端（能力不可证），而每一行
  // 都要爬一次 fiber 链，所以取一个有界的前缀，绝不扫全表。
  var TOPMOST_AUTOTOP_WITNESS_MAX = 4;
  var autoTopState = {
    passes: 0, settleMiss: 0, changes: 0, calls: 0, blocked: 0, refused: 0,
    unproven: 0, deferred: 0, exhausted: 0, noCandidate: 0, alreadyTop: 0,
    noBaseline: 0, confirmed: 0, failed: 0, awaiting: 0, absorbed: 0,
    budget: TOPMOST_AUTOTOP_MAX, owner: '', lastId: '', lastReason: '',
  };
  // 上一次【已证明】顺序里的会话 id，和【上一趟观察到的】顺序。两者都只是
  // "上一次看到什么"的记忆，任何持久化槽都不写它。
  var autoTopIds = [];
  var autoTopSeen = [];
  // 待纠正的那一次变化：{ ids, id, tried }。
  // 基线【不再】在尝试时推进，而是在下一趟【确认】之后才推进。被共享闸挡住、宿主
  // 抛异常、宿主 reject、宿主 resolve 了但 order 没动——这四种一律把这份待办留
  // 到下一趟，于是"新出现的那一项停在最底部"这一次变化不会被吃掉。tried 记的是
  // 有没有真的叫过 cap.fn：没叫过（闸被别人占着）不算一次失败，也不扣预算。
  var autoTopPending = null;
  // 预算按【确认失败】扣，不是按【尝试】扣：一次成功落位不花钱，被闸挡住 / 抛
  // 异常 / reject / resolve 了但 order 没动才花一次。返回是否真的扣掉了。
  function topmostCharge(rt, id, st) {
    if (!rt) return false;
    if (rt.owner !== id) return false;
    if (!(rt.budget > 0)) return false;
    rt.budget = rt.budget - 1;
    st.budget = rt.budget;
    return true;
  }
  // 「这一份比基线【更小】」：每个成员都还在，且真的少了人。用户取消置顶就是这样
  // 发生的，而我们不纠正移除，所以要把它认成一份稳定的新成员集。
  function topmostShrankTo(ids, prev) {
    if (ids.length >= prev.length) return false;
    for (var i = 0; i < ids.length; i++) if (prev.indexOf(ids[i]) < 0) return false;
    return true;
  }
  // 与 topLockRuntime 同一套纪律：存不下的窗口 = 拒绝，绝不是给一份用完即弃的
  // 预算（那正是 r3 的 w3 缺陷）。
  function autoTopRuntime() {
    var r = window[TOPMOST_AUTOTOP_KEY];
    if (r && typeof r === 'object') return r;
    var fresh = { owner: '', budget: 0, reason: '' };
    try {
      window[TOPMOST_AUTOTOP_KEY] = fresh;
    } catch (e) {
      return null;
    }
    if (window[TOPMOST_AUTOTOP_KEY] !== fresh) return null;
    return fresh;
  }
  // 本地 id 的形状。与锁模块的 topLockValidId 同一条判据，抄一份而不是跨块
  // 调用，原因同上（两块在离线套件里各自切出来编译）。认不出就不是本地 id。
  function topmostAutoTopId(id) {
    if (typeof id !== 'string' || !id) return false;
    if (/^[0-9]+$/.test(id)) return false;
    return /^mvs_[A-Za-z0-9]+$/.test(id);
  }
  function topmostSameIds(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  // 一份【已证明】的本地视图，或 null。见证行取有界的前几行：置顶区的行在
  // DOM 里本来就在最前，所以第一行通常就是它。每一份都走同一条
  // topmostCapability，所以 fiber 树、唯一 hook、local 源、只读探针这一整套
  // 证明一步都不会少。
  function topmostAutoTopCapability() {
    var rows = document.querySelectorAll('[data-session-id]');
    var n = rows.length < TOPMOST_AUTOTOP_WITNESS_MAX ? rows.length : TOPMOST_AUTOTOP_WITNESS_MAX;
    for (var i = 0; i < n; i++) {
      var cap = topmostCapability(rows[i]);
      if (!cap.available || !cap.order || !cap.order.length) continue;
      if (typeof cap.fn !== 'function' || typeof cap.probe !== 'function') continue;
      return cap;
    }
    return null;
  }
  // capIn 由 apply() 那一趟解析好传进来，让 24 段与下面那段共用同一份已证明的
  // order。传空就自己解析一次：离线套件是直接调本函数的，那边没有 apply()。
  function topmostAutoTopTick(capIn) {
    if (disposed) return;
    autoTopState.passes++;
    var cap = capIn || topmostAutoTopCapability();
    if (!cap) { autoTopState.unproven++; autoTopState.lastReason = 'view-unstable'; return; }
    var ids = [];
    for (var i = 0; i < cap.order.length; i++) {
      var it = cap.order[i];
      if (it && it.type === 'session' && it.id != null) ids.push(String(it.id));
    }
    // 空数组证明不了任何东西：它既可能是"还没加载"，也可能是"用户刚取消全部
    // 置顶"。不写，并且不动基线。
    if (!ids.length) { autoTopState.unproven++; autoTopState.lastReason = 'view-unstable'; return; }
    // 稳定两趟才认。变化中的那一趟只更新"上一趟观察到的"。
    if (!topmostSameIds(ids, autoTopSeen)) {
      autoTopSeen = ids.slice();
      autoTopState.settleMiss++;
      // 这一趟不是"什么都没看见"，而是"看见了一份【比成员基线更小】的稳定视图"：
      // 用户取消置顶就是这样发生的，而我们不纠正移除，所以要把它认成新的成员基线。
      // 不认的话，"取消一次、再点一次置顶"会回到与基线【逐字节相同】的顺序，那一
      // 项就再也不会被认成新成员，对抗测试 R 段正是这一条。纯拖拽（成员集合不变）
      // 走不到这里，所以这条绝不撤销用户的拖拽。
      if (!autoTopPending && autoTopIds.length && topmostShrankTo(ids, autoTopIds)) {
        autoTopIds = ids.slice();
        autoTopState.absorbed++;
      }
      return;
    }
    var prev = autoTopIds;
    // 这一趟锁顶的落点。锁顶在场且【这一趟自己的 order】能证明它就在 raw[0] 时，
    // 我们不是让位，是把落点从 0 挪到 1（锁保持第一，新对话紧跟其后）；证不出来
    // （失踪 / 不在 0 / source 不对 / 视图不可证）时才让位。
    var lockSlot = topmostLockSlot(cap);
    // 让位仍然【提到扣费之前】（A13）：锁顶在场却证不出它的落点时，那一段 order
    // 的变化不是我们造成的，待办留着（不确认、不扣费），deferred 照常 +1，这一趟
    // 一次宿主写都不发生。放回待办确认之后，那几次扣费会把预算白白吃掉，等锁顶
    // 真正能被证实、真正的补写机会来了的时候，预算已经没了。
    if (autoTopPending && lockSlot.blocked) {
      autoTopState.deferred++;
      autoTopState.lastReason = 'toplock-other';
      return;
    }
    // 先确认上一次待纠正的那一次变化。只有确认了（目标真落到【它该落的那一位】，或
    // 那一份形态已经消失）基线才推进；确认失败则扣一次预算并把待办留到下一趟。被闸
    // 挡、抛异常、reject、resolve 了但 order 没动，四种都落在下面这三条里。
    if (autoTopPending) {
      // 待办的落点前提是否还成立？锁顶出现 / 释放 / 切换都会改落点，而那不是我们
      // 造成的失败：前提变了就【不判定、不扣费】，只把待办重新指向新落点。
      var autoPendingSlot = topmostTargetSlot(cap, ids, autoTopPending.id, lockSlot);
      var pendSame = autoTopPending.slot === autoPendingSlot
        && autoTopPending.lock === (lockSlot.lock || '');
      if (lockSlot.lock && autoTopPending.id === lockSlot.lock) {
        // 待办的目标就是锁顶自己。锁顶已经把它按在 raw[0]，那一次写【成了】——
        // 它不是失败，不扣预算。【也不推进基线】：这一趟里还没被消费的新成员不能
        // 被这一次作废顺带吞掉（吞掉了它们就再也不会被补）。待办就此作废，下面
        // 照常挑选别的新成员。
        autoTopPending = null;
        autoTopState.lastReason = 'lock-absorbed';
      } else if (topmostAtSlot(cap, ids, autoTopPending.id, autoPendingSlot)) {
        autoTopIds = ids.slice();
        autoTopPending = null;
        autoTopState.confirmed++;
        autoTopState.lastReason = 'landed';
        prev = autoTopIds;
      } else if (!pendSame) {
        if (hostCallBusy()) {
          // 我们那一次调用还在飞：等它结算，落点前提变了也不在这里重指向 —— 那会
          // 把在途 attempt 的证据（tried / ids 快照）抹掉，等于替它免了账。
          autoTopState.awaiting++;
          autoTopState.lastReason = 'awaiting-host';
          return;
        }
        // 前提变了（锁顶出现 / 释放 / 切换）：先按【旧落点】判那一次写。它在旧落点
        // 上 = 写成了（不扣费）；不在 = 那一次写没落位（扣一次预算，和我们自己造成
        // 的失败同一套记账，绝不因为前提变了就免账）。然后按新落点重算。
        if (!topmostAtSlot(cap, ids, autoTopPending.id, autoTopPending.slot)) {
          if (autoTopPending.tried && topmostCharge(autoTopRuntime(), autoTopPending.id, autoTopState)) {
            autoTopState.failed++;
          }
        }
        autoTopPending.slot = autoPendingSlot;
        autoTopPending.lock = lockSlot.lock || '';
        autoTopState.lastReason = 'slot-changed';
      } else if (hostCallBusy()) {
        // 宿主那次调用还在飞：这一趟【不下结论】，不扣预算，也不再写一次。
        autoTopState.awaiting++;
        autoTopState.lastReason = 'awaiting-host';
        return;
      } else if (topmostSameIds(ids, autoTopPending.ids)) {
        // 形态还在、目标没到该落的位 = 确认失败。待办留着，下面按"这次变化还在"走。
        if (autoTopPending.tried && topmostCharge(autoTopRuntime(), autoTopPending.id, autoTopState)) {
          autoTopState.failed++;
        }
        autoTopState.lastReason = 'confirm-failed';
      } else {
        // 形态没了（被别人的纠正改写，或用户自己动了）：这一次没落位，扣一次预算，
        // 待办作废，基线认下这份新观察。
        if (autoTopPending.tried && topmostCharge(autoTopRuntime(), autoTopPending.id, autoTopState)) {
          autoTopState.failed++;
        }
        autoTopPending = null;
        autoTopIds = ids.slice();
        prev = autoTopIds;
        autoTopState.lastReason = 'confirm-failed-shape';
      }
    }
    // 首趟与基线趟只记录，不写：没有"上一份可信顺序"就没有"新成员"。
    if (!prev.length) {
      autoTopIds = ids.slice();
      autoTopState.noBaseline++;
      autoTopState.lastReason = 'baseline-armed';
      return;
    }
    if (topmostSameIds(prev, ids)) return;              // 顺序没变：一次调用都不考虑
    autoTopState.changes++;
    // 锁顶在场、却证不出它就在 raw[0]：让位。那是用户按过按钮授权的一次意图，它的
    // 代次与维持预算都归它，我们在这里插一脚只会和它对拉。
    // 让位只【推迟】这一次补写，绝不把它取消：这里既不推进基线、也不建待办，于是
    // 让位期间到达的新成员留在基线之外，锁顶一旦能被证实仍会被认成新成员并补到
    // 它该落的位（这条是 D1 修过的形状，抄同一条，不各自发明）。这一分支里【不得】
    // 出现任何宿主写，deferred 也仍然每趟 +1。
    if (lockSlot.blocked) {
      autoTopState.deferred++;
      autoTopState.lastReason = 'toplock-other';
      return;
    }
    // 候选 = 这次【新出现】的成员，按下标从小到大逐个试。被探针拒绝的那一个（只读
    // / 非本地 id）不吃掉整批：跳过它，同批里下一个可写的继续。一次变化仍然【一趟最
    // 多一次】宿主写——找到第一个可写的就 break，绝不在同一趟里写第二次。
    var pick = -1;
    var refusalReason = '';
    for (var j = 0; j < ids.length; j++) {
      if (prev.indexOf(ids[j]) >= 0) continue;
      var one = ids[j];
      // 锁顶自己永不当候选：它必须留在 raw[0]，我们只写它后面那一位。
      if (lockSlot.lock && one === lockSlot.lock) continue;
      if (!topmostAutoTopId(one)) { refusalReason = 'not-local-id'; continue; }
      var ro;
      try { ro = !!cap.probe(one, cap.source); } catch (e) { ro = true; }
      if (ro) { refusalReason = 'readonly-session'; continue; }
      pick = j;
      break;
    }
    // 这一批里一个可写的都没有：没有任何东西需要纠正，认下这份观察（否则每趟都要
    // 重探一次同一个只读目标）。成员没变就一个候选也没有，那是用户自己的拖拽，
    // 绝不撤销。
    if (pick < 0) {
      autoTopState.noCandidate++;
      if (refusalReason) { autoTopState.refused++; autoTopState.lastReason = refusalReason; }
      else autoTopState.lastReason = 'no-new-member';
      autoTopIds = ids.slice();
      return;
    }
    // 目标已经在【它该落的那一位】上：无锁 = 置顶区最顶，有锁 = 紧跟锁顶之后。
    // 一次写都不做（也不消耗预算）。
    var autoSlot = topmostTargetSlot(cap, ids, ids[pick], lockSlot);
    if (topmostAtSlot(cap, ids, ids[pick], autoSlot)) {
      autoTopState.alreadyTop++;
      autoTopState.lastReason = 'already-top';
      autoTopIds = ids.slice();
      return;
    }
    var id = ids[pick];
    autoTopState.lastId = id;
    var rt = autoTopRuntime();
    if (!rt) { autoTopState.blocked++; autoTopState.lastReason = 'runtime-unavailable'; return; }
    // 换一个目标 = 新的预算；同一个目标用完就停（w4 那条"只有可信手势才补满"
    // 的纪律在这里的形状是：只有【新出现的另一项】才补满）。
    if (rt.owner !== id) { rt.owner = id; rt.budget = TOPMOST_AUTOTOP_MAX; rt.reason = ''; }
    autoTopState.owner = rt.owner;
    autoTopState.budget = rt.budget;
    if (rt.budget < 1) {
      autoTopState.budget = 0;
      autoTopState.exhausted++;
      autoTopState.lastReason = 'budget-exhausted';
      return;
    }
    var ticket = hostCallTakeTimed(function () {
      autoTopState.blocked++;
      autoTopState.lastReason = 'host-timeout';
    });
    // 闸被别人占着：一次宿主写都不发生，但这一次变化【留在待办里】，闸一释放就补。
    if (!ticket) {
      autoTopState.blocked++;
      autoTopState.lastReason = 'gate-unavailable';
      autoTopPending = { ids: ids.slice(), id: id, tried: false, slot: autoSlot, lock: lockSlot.lock || '' };
      return;
    }
    // 待办【在调用之前】就记上：同步抛异常、reject、resolve 之后 order 没动，这三
    // 种都要被下一趟认出来，而不是在这一趟就把这次变化吃掉。
    autoTopPending = { ids: ids.slice(), id: id, tried: true, slot: autoSlot, lock: lockSlot.lock || '' };
    autoTopState.calls++;
    autoTopState.lastReason = 'calling';
    var ret;
    try {
      // EXACTLY three arguments, and it is the SAME single write the other two
      // entries use. No index means "append", which is the bug being corrected.
      // 落点：无锁 = 0，锁顶已证实在 raw[0] = 1（锁保持第一，目标紧跟其后）。
      ret = cap.fn(id, true, autoSlot);
    } catch (e) {
      hostCallRelease(ticket);
      autoTopState.blocked++;
      autoTopState.lastReason = 'call-threw';
      return;
    }
    // A resolved promise means "the host finished handling it", never "it
    // worked": 这里【不】推进基线、也【不】扣预算，落位与否留给下一趟确认。闸由它
    // 自己的结算释放，而且只释放它自己那一张票。
    Promise.resolve(ret).then(function () {
      if (!hostCallRelease(ticket)) return;
      autoTopState.lastReason = 'host-returned';
    }, function () {
      if (!hostCallRelease(ticket)) return;
      autoTopState.blocked++;
      autoTopState.lastReason = 'host-rejected';
    });
  }

  // ---------------------------------------------------------------------
  // 已置顶的会话开始对话后，自动浮到置顶区最顶部（R1）
  //
  // 用户 2026-10-05 报的头一条：会话【已经置顶】、而且【正在对话】，它仍停在置顶
  // 区原来的位置，想看它得自己往下翻或者把它拖上去。上面那段（24）管的是"刚点
  // 置顶的那一项落在最底部"，判据是【成员变了没有】；本段管的是"本来就在置顶区
  // 里的某一项开始跑起来"，判据是【状态变了没有】。两件事不同源，所以判据必须
  // 不同：24 段看见任何一个新成员就动一次，本段看见一个旧成员从 idle 变成
  // running 才动一次。
  //
  // 状态从哪来，为什么不是 DOM 行：
  //   置顶区折叠起来时第 7 名起根本不在 DOM 里（F1 已证），所以"页面里有几行"
  //   根本不是"顺序有几位"。拿 DOM 行当真相，等于把一份被截断的视图当成完整
  //   顺序——折叠一次就够把第 7 位以下的会话永久漏掉。这里【一行 DOM 都不查】：
  //   成员与下标来自宿主自己的 order，状态来自 apply() 这一趟已经算好的那份 map。
  //   那份 map 是 daemon 的 db.snapshot() 导出的，只含 bucket !== idle 的 id
  //   （status-db.mjs 的 snapshot() 明确过滤掉 idle），所以 map[id] === 'running'
  //   就是"此刻在跑"，map 里查不到就是 idle。本函数【不新开任何查询】：另查一次
  //   SQLite 就是多一个与真实轮询不同步的旁路，而且那条旁路没有第二个轮询节拍。
  //
  // 触发判据只有一种，就这一拍动一次手：
  //   上一趟记的 running 是 false、这一趟 map[id] === 'running'、且它在本趟
  //   order 里下标 > 0。
  //     持续 running   : 不再动。一次对话被反复顶到最顶就是这条路走歪了。
  //     running -> idle: 【不回位】。用户没有要求回位，而且回位就得记住原位，等于
  //                      给每个置顶项多挂一份状态；不记反而更少写、更少错。
  //     下标变化       : 永不动作。那是用户自己的拖拽，不是状态变化。判据是状态
  //                      不是位置——这一条与 24 段"判据是成员不是下标"是同一个
  //                      教训的两面，别把两段的判据抄串。
  //
  // 已知限制，如实记在这里（不是缺陷，是轮询的性质）：
  //   本段只在 daemon 的轮询节拍上跑，节拍是 2500ms（daemon.mjs 的 intervalMs
  //   默认 2500）。一个在 2.5s 之内就起完的短对话，可能整段落在两次采样之间，
  //   一次都没有被观察到，于是这一次不上浮。这不是漏判，是"没看见"；要看见它
  //   就得提高轮询频率，那会把 SQLite 的读放大到用户能感知的程度，不划算。
  //
  // 有界，四道：
  //   1. 预算按【会话】分，每会话 3 次，住 window 上（存不下就 fail closed，绝不
  //      给一份用完即弃的预算）。扣的是【确认失败】——被闸挡住 / 抛异常 / reject /
  //      resolve 了但 order 没动——不是每次尝试；真落位的那一次不花钱。
  //   2. 一次状态变化最多一次写：这一趟找到第一个可写的目标就 break，绝不写第二
  //      次；而这一趟没写成（闸被占、抛异常、reject）时升沿【不消费】，待办留到
  //      闸空闲的下一趟补，与 24 段的让位形状同一条。
  //   3. order 不可证明时暂停，而且【不动基线】。
  //   4. 目标自己过 cap.probe，绝不借见证行的只读结论；云端数字 id 直接拒绝。
  var TOPMOST_PROMOTE_KEY = '__mmxStatusPinnedPromoteV1';
  var TOPMOST_PROMOTE_MAX = 3;
  var promoteState = {
    passes: 0, settleMiss: 0, changes: 0, noChange: 0, calls: 0, blocked: 0,
    refused: 0, unproven: 0, deferred: 0, exhausted: 0, alreadyTop: 0,
    noBaseline: 0, confirmed: 0, failed: 0, awaiting: 0,
    budget: TOPMOST_PROMOTE_MAX, lastId: '', lastReason: '',
    // 稳态纠正（用户 2026-10-30 新规则）的四个新计数。既有字段名一个不改，这四个
    // 是【新增】的；api.topmost().pinnedPromote 会带上它们，daemon 日志自然带出。
    //   steadyMoves     稳态纠正真正调用宿主写的次数
    //   steadySkipped   稳态判定"已经在目标位"而跳过（零写）的次数
    //   steadyBlocked   落点不可证（视图不可证 / source 不是 local / 锁顶不在
    //                   raw[0]）而零写的次数
    //   steadyExhausted 同一个 id 连续纠正失败到上限、停止纠正该 id 的次数
    steadyMoves: 0, steadySkipped: 0, steadyBlocked: 0, steadyExhausted: 0,
    // 稳态自己的失败计数（内部用，不进 api.topmost()）：promoteState.failed 是
    // 上升沿的语义（26.10 把它钉成 failed === max），稳态的失败不许混进去。
    steadyFailed: 0, steadyLastId: '', steadyLastReason: '',
  };
  // 上一趟的状态基线，按 id 存 { id, running }。
  // 刻意【按 id】而不是按下标：让位期间用户可能拖过顺序，按下标记的基线会在那
  // 一刻整体错位，之后每一次比较都在比错的东西。按 id 记的基线只是顺序旧一点，
  // 而本段的判据问的是"这一趟谁从 false 变成了 true"，按 id 记这件事仍然是真的。
  var promotePrev = [];
  // 上一趟【观察到的】顺序，只用来做"连续两趟相同"的防抖。变化中的那一趟只更新
  // 它，不碰 promotePrev。
  var promoteSeen = [];
  // 待上浮的那一条升沿：{ ids, id, tried }。基线【不】在判据之前推进，只有下一趟
  // 确认了（真的浮到了下标 0，或那一份顺序形态已经被别的纠正改写）才推进。被共享
  // 闸占着的那一趟不算消费掉这次升沿——闸一空闲就补，对抗测试 P.2 / Q.3 就是这
  // 一条。tried 记有没有真的叫过 cap.fn：没叫过不扣预算。
  var promotePending = null;
  // 与 autoTopRuntime / topLockRuntime 同一套纪律：槽存不下 = 拒绝，绝不是给一份
  // 用完即弃的预算（那正是 r3 的 w3 缺陷）。
  function promoteRuntime() {
    var r = window[TOPMOST_PROMOTE_KEY];
    if (r && typeof r === 'object') return r;
    // per：稳态那一段的【按 id】连续失败次数。放在同一个 window 槽里（不是模块
    // 变量）：一次重新注入不能顺手把"已经失败三次的那个 id"重新变成可写。
    var fresh = { owner: '', budget: 0, reason: '', per: {} };
    try {
      window[TOPMOST_PROMOTE_KEY] = fresh;
    } catch (e) {
      return null;
    }
    if (window[TOPMOST_PROMOTE_KEY] !== fresh) return null;
    return fresh;
  }

  // ---------------------------------------------------------------------
  // 稳态纠正：运行中的置顶会话持续上浮到锁顶之后（用户 2026-10-30 规则）
  //
  // 目标顺序（RAW 下标）：
  //   有锁顶且锁顶【已证实】在 raw[0]： [锁顶] + [running...] + [其余原顺序]
  //   无锁顶：                        [running...] + [其余原顺序]
  // running 组 = 当前 bucket 是 running 的置顶会话，【排除锁顶自身】；组内保持宿主
  // 当前相对顺序（它们谁在前是宿主说了算，我们不重排彼此）。目标 RAW 下标 =
  // (有锁 ? 1 : 0) + 组内排名。
  //
  // 落点不可证（视图不可证 / source 不是 local / 锁顶不在 raw[0]）时一次宿主写都
  // 不发生：与上升沿那套 blocked 语义同一条，绝不写到猜出来的位置上。
  //
  // 预算与上升沿【共用】同一个 promoteRuntime()（同一 owner、同一 3 格）：稳态确认
  // 失败也扣同一格，但【不】动 promoteState.failed（那是上升沿的语义，26.10 把它
  // 钉成 failed === max），稳态自己的失败数记在 steadyFailed 里。
  //
  // 一趟最多一次宿主写：上升沿一旦在本趟写过，稳态本趟根本不参与（见
  // pinnedPromoteTick 里的 wrote 闸）。两个纠正器绝不连着写同一个 id。
  // ---------------------------------------------------------------------
  // 稳态自己的待办：{ id, slot, tried }。【不】复用 promotePending —— 那一趟是上升
  // 沿的语义（落点前提变化、基线推进、锁吸收），复用它会把两套判据搅在一起。
  var steadyPending = null;

  // --no-reorder（cfg.reorder === false）时，【稳态上浮】这一条新特性零写。
  //
  // 口径要说准：--no-reorder 关的是 applyReorder（列表内部的搬移）与稳态上浮；
  // 上升沿（新起跑的那一项补写）与 auto 段（新置顶补到最顶）本来就独立于
  // reorder 运行，HEAD 也如此，本开关不动它们。
  //
  // 读的是 cfg.reorder，不是状态：状态永远由 daemon 的 map 送来（26.13 那条门说
  // 的是"不自己查状态"）。判据住在【稳态那一趟的入口】，所以 pinnedPromoteTick
  // 自己的源码里一个 cfg 都没有。
  //
  // 那个 typeof 守卫只有一个用途：离线套件把这一段切出来单独编译时不带 cfg，
  // 守卫让那些切片照样跑得起来。没有 cfg 时按【开着】处理，与页面默认值
  // reorder: true 一致。
  function promoteReorderAllowed() {
    if (typeof cfg === 'undefined') return true;
    return cfg.reorder !== false;
  }

  // 一个会话 id 在宿主 RAW order 里的下标。RAW 是因为宿主那个插入下标本来就是
  // RAW 下标：order 里可能混着非会话行，而本模块比较的那份 ids 只含会话行。
  function steadyRawIndex(cap, id) {
    if (!cap || !cap.order || !isArray(cap.order)) return -1;
    for (var i = 0; i < cap.order.length; i++) {
      var it = cap.order[i];
      if (it && it.type === 'session' && String(it.id) === id) return i;
    }
    return -1;
  }

  // 同一个 id 已经连续失败多少次（稳态自己的刹车）。存放在 promoteRuntime() 那个
  // window 槽的 per 里。
  function steadyFailCount(rt, id) {
    if (!rt || !rt.per) return 0;
    var n = rt.per[id];
    return typeof n === 'number' ? n : 0;
  }

  // 稳态确认失败时的记账：扣【同一个】promoteRuntime() 的同一格预算（两个纠正器
  // 共享一份上限），同时把【按 id】的连续失败次数 +1。失败数记在 steadyFailed 上
  // ——promoteState.failed 是上升沿的语义（26.10 钉死了它），不许混进去。
  function steadyCharge(rt, id) {
    if (!rt) return false;
    if (!rt.per) rt.per = {};
    rt.per[id] = steadyFailCount(rt, id) + 1;
    if (rt.owner === id && rt.budget > 0) rt.budget = rt.budget - 1;
    promoteState.steadyFailed++;
    return true;
  }

  // 稳态那一趟。任何异常都不许冒到 refresh 上去：失败只记 reason。
  function promoteSteadyPass(cap, ids, next, lockSlot, activeMeta) {
    try {
      if (!cap || !cap.order || !isArray(cap.order)) {
        promoteState.steadyBlocked++;
        promoteState.steadyLastReason = 'view-unstable';
        return;
      }
      if (cap.source !== 'local') {
        promoteState.steadyBlocked++;
        promoteState.steadyLastReason = 'source-not-local';
        return;
      }
      // 锁顶在场却证不出它在 raw[0]：让位，零写（与上升沿同一条 blocked 语义）。
      if (lockSlot && lockSlot.blocked) {
        promoteState.steadyBlocked++;
        promoteState.steadyLastReason = 'toplock-other';
        return;
      }
      var hasLock = !!(lockSlot && lockSlot.lock);
      var topId = newMainTopId(cap, ids, lockSlot);
      if (hasLock && topId === lockSlot.lock) topId = '';
      // running 组：当前 bucket=running 的置顶会话，排除锁顶自身与新主会话，保持宿主相对顺序。
      var group = [];
      for (var g = 0; g < next.length; g++) {
        if (!next[g].running) continue;
        if (hasLock && next[g].id === lockSlot.lock) continue;
        if (topId && next[g].id === topId) continue;
        group.push(next[g].id);
      }
      // 上一趟的稳态待办：落位了就销账（该 id 的连续失败计数清零），没落位就扣一格
      // 预算（没真的叫过宿主的不算失败）。
      if (steadyPending) {
        var pend = steadyPending;
        steadyPending = null;
        var rt0 = promoteRuntime();
        if (steadyRawIndex(cap, pend.id) === pend.slot) {
          if (rt0 && !rt0.per) rt0.per = {};
          if (rt0) rt0.per[pend.id] = 0;
          promoteState.steadyLastReason = 'steady-landed';
        } else if (pend.tried) {
          steadyCharge(rt0, pend.id);
          promoteState.steadyLastReason = 'steady-confirm-failed';
        }
      }
      // 没有运行中的置顶会话：无事可做，零写。
      if (!group.length) return;
      var base = topmostBaseSlot(cap) + (hasLock ? 1 : 0) + (topId ? 1 : 0);
      // 第三参 activeMeta：daemon 下发的活跃运行记录（{ id, activeRunningSequence,
      // activeRunningSinceMs, sortable } 数组）。接了（非 undefined/null）才按序列排
      // running 组；没接（旧调用方）保留旧宿主相对序语义。
      // 接了但某个 running 成员证不出位置（缺记录 / sortable 非 true / 字段非数字）：
      // 整趟 fail-closed 零写（与上面各 blocked 分支同一条语义）。
      // 不用 createdAtMs、首次观察顺序或 DOM 判断 latest。
      if (activeMeta !== undefined && activeMeta !== null) {
        var activeById = Object.create(null);
        for (var am = 0; am < activeMeta.length; am++) {
          var aRec = activeMeta[am];
          if (aRec && typeof aRec.id === 'string') activeById[aRec.id] = aRec;
        }
        // Filter group to only include members with valid sortable metadata.
        // Members MISSING from activeMeta entirely -> fail-closed (zero write).
        // Members with sortable===false (stale) -> excluded from sort, do NOT block.
        var sortableGroup = [];
        for (var au = 0; au < group.length; au++) {
          var gid = group[au];
          var aU = activeById[gid];
          if (!aU) {
            // Missing record entirely -> fail-closed
            promoteState.steadyBlocked++;
            promoteState.steadyLastReason = 'active-meta-unprovable';
            return;
          }
          if (aU.sortable === true &&
              typeof aU.activeRunningSequence === 'number' &&
              typeof aU.activeRunningSinceMs === 'number') {
            sortableGroup.push(gid);
          }
          // else: sortable===false or invalid fields -> stale, exclude from sort, don't block
        }
        // If no sortable members, nothing to sort (but don't fail-closed, stale-only group)
        if (!sortableGroup.length) return;
        // running 组排序：activeRunningSequence 降序、activeRunningSinceMs 降序、
        // 最后按当前 cap.order 下标稳定打平（序列相等时保留现有宿主序）。
        var orderPos = Object.create(null);
        for (var op = 0; op < cap.order.length; op++) {
          var oIt = cap.order[op];
          if (oIt && oIt.type === 'session' && oIt.id != null) orderPos[String(oIt.id)] = op;
        }
        sortableGroup.sort(function (xA, xB) {
          var mx = activeById[xA], my = activeById[xB];
          if (my.activeRunningSequence !== mx.activeRunningSequence)
            return my.activeRunningSequence - mx.activeRunningSequence;
          if (my.activeRunningSinceMs !== mx.activeRunningSinceMs)
            return my.activeRunningSinceMs - mx.activeRunningSinceMs;
          return (orderPos[xA] || 0) - (orderPos[xB] || 0);
        });
        group = sortableGroup;
      }
      // 目标：组里第 k 个（k 从 0 起）占 base+k。已经在目标位上的跳过。
      var candId = '';
      var candSlot = -1;
      for (var k = 0; k < group.length; k++) {
        var gid = group[k];
        var want = base + k;
        if (steadyRawIndex(cap, gid) === want) continue;
        candId = gid;
        candSlot = want;
        break;                                   // 一次最多一项：下标最小的那一个
      }
      if (candSlot < 0) {
        promoteState.steadySkipped++;
        promoteState.steadyLastReason = 'steady-already-in-place';
        return;
      }
      // 目标必须是自己那个本地 id（云端数字 id 与上升沿同一条线）。
      if (!topmostAutoTopId(candId)) {
        promoteState.steadyLastReason = 'not-local-id';
        return;
      }
      // 目标自己过宿主的只读探针：见证行的结论不能借给别的 id。
      var readOnly;
      try { readOnly = !!cap.probe(candId, cap.source); } catch (e) { readOnly = true; }
      if (readOnly) {
        promoteState.steadyLastReason = 'readonly-session';
        return;
      }
      var rt = promoteRuntime();
      if (!rt) {
        promoteState.steadyLastReason = 'runtime-unavailable';
        return;
      }
      // 换一个会话 = 新的预算（与上升沿同一条纪律：同一 owner 共享 3 格）。
      if (rt.owner !== candId) {
        rt.owner = candId;
        rt.budget = TOPMOST_PROMOTE_MAX;
        rt.reason = '';
      }
      // 共享预算用完：这个 id 到此为止，不再纠正（避免无限抖动）。
      if (!(rt.budget > 0)) {
        promoteState.steadyExhausted++;
        promoteState.steadyLastReason = 'steady-budget-exhausted';
        return;
      }
      // 同一个 id 已经连续失败三次：停手（这条按 id 计数，是上面那份共享预算的
      // 补充：共享预算跟着 owner 走，两个纠正器交替纠正不同 id 时 owner 会换）。
      if (steadyFailCount(rt, candId) >= TOPMOST_PROMOTE_MAX) {
        promoteState.steadyExhausted++;
        promoteState.steadyLastReason = 'steady-exhausted';
        return;
      }
      // 与「到最顶」菜单项、红色锁顶按钮、上升沿共用同一把闸。谁先拿到谁写。
      var ticket = hostCallTakeTimed(function () {
        promoteState.steadyLastReason = 'steady-host-timeout';
      });
      if (!ticket) {
        steadyPending = { id: candId, slot: candSlot, tried: false };
        promoteState.steadyLastReason = 'steady-gate-unavailable';
        return;
      }
      promoteState.steadyMoves++;
      promoteState.steadyLastId = candId;
      steadyPending = { id: candId, slot: candSlot, tried: true };
      var ret;
      try {
        // EXACTLY three arguments, and it is the SAME single write the other
        // entries use: 移动只走宿主 handlePinSession，绝不 insertBefore 改 DOM。
        ret = cap.fn(candId, true, candSlot);
      } catch (e) {
        hostCallRelease(ticket);
        promoteState.steadyLastReason = 'steady-call-threw';
        return;
      }
      // A resolved promise means "the host finished handling it", never "it
      // worked": 这里【不】销账，落位与否留给下一趟确认。
      Promise.resolve(ret).then(function () {
        if (!hostCallRelease(ticket)) return;
        promoteState.steadyLastReason = 'steady-host-returned';
      }, function () {
        if (!hostCallRelease(ticket)) return;
        promoteState.steadyLastReason = 'steady-host-rejected';
      });
    } catch (e) {
      promoteState.steadyLastReason = 'steady-threw';
    }
  }
  // status 是 apply() 那一趟算好的那份状态 map（daemon 的 snapshot 过滤掉 idle），
  // 原样传进来，本段不重查。capIn 同理，见上面 apply() 里的注释。
  function pinnedPromoteTick(capIn, status, activeMeta) {
    if (disposed) return;
    promoteState.passes++;
    var cap = capIn || topmostAutoTopCapability();
    // 本趟有没有产生过宿主写（cap.fn）。稳态那一段只在【没有】的时候参与：一趟
    // 总共最多一次宿主写，两个纠正器绝不连着写同一个 id（用户 2026-10-30 规则）。
    var wrote = false;
    // 稳态那一段要等的前提：基线已经立起来（顺序已经连续两趟一样）。
    var steadyReady = false;
    try {
      // 证明不了就什么都不做，而且【不动基线】：这样视图恢复之后，让位/不可证明
      // 期间开始对话的那一项仍然会被认出来。
      if (!cap) {
        promoteState.unproven++;
        promoteState.steadyBlocked++;
        promoteState.lastReason = 'view-unstable';
        return;
      }
      var ids = [];
      for (var i = 0; i < cap.order.length; i++) {
        var it = cap.order[i];
        if (it && it.type === 'session' && it.id != null) ids.push(String(it.id));
      }
      // 空数组证明不了任何东西：它既可能是"还没加载"，也可能是"用户刚取消全部
      // 置顶"。不写，并且不动基线。
      if (!ids.length) {
        promoteState.unproven++;
        promoteState.steadyBlocked++;
        promoteState.lastReason = 'view-unstable';
        return;
      }
      var st = status || {};
      var next = [];
      for (var n = 0; n < ids.length; n++) {
        next.push({ id: ids[n], running: st[ids[n]] === 'running' });
      }
      // 连续两趟 order 一致（成员与顺序都同）才允许动作。宿主冷启动的头几帧还在往
      // order 里灌数据，一份只出现过一帧的顺序不能当"上一次看到什么"。
      if (!topmostSameIds(ids, promoteSeen)) {
        promoteSeen = ids.slice();
        promoteState.settleMiss++;
        return;
      }
      var prev = promotePrev;
      // 这一趟锁顶的落点，与自动到顶那一段同一条判据：锁顶已证实在 raw[0] 时落点是
      // 1（锁保持第一，正在跑的那一项紧跟其后），证不出来时才让位。
      // 【提前到这里】：稳态那一段算的是"锁顶后面那一位"，用的就是这一个落点，
      // 而它从基线趟之后就要开始参与，落点必须在那之前就算好。
      var lockSlot = topmostLockSlot(cap);
      // 首趟与基线趟只记录，不写：没有"上一趟的状态"就没有"状态变了"。
      if (!prev.length) {
        promoteSeen = ids.slice();
        promotePrev = next;
        promoteState.noBaseline++;
        promoteState.lastReason = 'baseline-armed';
        return;
      }
      // 基线立起来了，从这一趟起稳态纠正可以参与（它不用"上一趟的状态"，但同样
      // 需要一个已经被证明稳定的视图）。
      steadyReady = true;
      // 让位时【不推进状态基线】：让位期间开始对话的那一项要留在基线之外，锁顶一旦
      // 能被证实仍会被认成"刚刚开始对话"并被浮上去。这正是 D1（24.10b/24.10c）修过
      // 的形状，抄同一条，不各自发明。
      // 本分支里不得出现任何宿主写，deferred 仍然每趟 +1。
      //
      // 语句顺序在这里是【承重】的，不是排版：这一段让位必须排在下面的待办确认
      // （那是本段唯一扣预算的地方）之前，否则锁在场期间的 order 变化同样会被当成
      // "这次上浮没落位"而扣费——24 段踩过这个坑，见那里的同名注释。
      if (lockSlot.blocked) {
        promoteState.deferred++;
        promoteState.lastReason = 'toplock-other';
        return;
      }
      // 基线【不】在判据之前推进。升沿留在 promotePending 里，直到下一趟确认它：真的
      // 浮到了下标 0（成功，不扣预算），或者那一份顺序形态已经被别的纠正改写（这一
      // 次没落位，扣一次预算，基线认下新观察）。确认失败时基线原地不动，于是这一条
      // 升沿在闸空闲的下一趟仍会被认出来并再浮一次。
      if (promotePending) {
        // 落点前提是否还成立？锁顶出现 / 释放 / 切换都会改落点，而那不是我们造成的
        // 失败：前提变了就【不判定、不扣费】，只把待办重新指向新落点。
        var pendingSlot = topmostTargetSlot(cap, ids, promotePending.id, lockSlot);
        var pendSame = promotePending.slot === pendingSlot
          && promotePending.lock === (lockSlot.lock || '');
        if (lockSlot.lock && promotePending.id === lockSlot.lock) {
          // 待办的目标就是锁顶自己。锁顶已经把它按在 raw[0]，那一次上浮【成了】——
          // 它不是失败，不扣预算。【也不推进状态基线】：这一趟里别的升沿不能被这一次
          // 作废顺带吞掉（吞掉了它们就再也不会被浮上去）。待办就此作废，下面照常
          // 挑选别的升沿。
          promotePending = null;
          promoteState.lastReason = 'lock-absorbed';
        } else if (topmostAtSlot(cap, ids, promotePending.id, pendingSlot)) {
          promotePrev = next;
          promotePending = null;
          promoteState.confirmed++;
          promoteState.lastReason = 'landed';
          return;
        } else if (!pendSame) {
          if (hostCallBusy()) {
            // 我们那一次调用还在飞：等它结算，落点前提变了也不在这里重指向 —— 那会
            // 把在途 attempt 的证据（tried / ids 快照）抹掉，等于替它免了账。
            promoteState.awaiting++;
            promoteState.lastReason = 'awaiting-host';
            return;
          }
          // 前提变了：先按【旧落点】判那一次写。它在旧落点上 = 写成了（不扣费）；
          // 不在 = 那一次写没落位（扣一次预算，和我们自己造成的失败同一套记账）。
          if (!topmostAtSlot(cap, ids, promotePending.id, promotePending.slot)) {
            if (promotePending.tried && topmostCharge(promoteRuntime(), promotePending.id, promoteState)) {
              promoteState.failed++;
            }
          }
          promotePending.slot = pendingSlot;
          promotePending.lock = lockSlot.lock || '';
          promoteState.lastReason = 'slot-changed';
        } else if (hostCallBusy()) {
          promoteState.awaiting++;
          promoteState.lastReason = 'awaiting-host';
          return;
        } else {
          if (promotePending.tried && topmostCharge(promoteRuntime(), promotePending.id, promoteState)) {
            promoteState.failed++;
          }
          if (topmostSameIds(ids, promotePending.ids)) {
            // 形态还在：这次升沿没落位，扣一次预算，待办留到下一趟。
            promoteState.lastReason = 'confirm-failed';
          } else {
            promoteState.lastReason = 'confirm-failed-shape';
            promotePending = null;
            promotePrev = next;
            return;
          }
        }
      }
      // Object.create(null)：这份查找表只认"自家键"。用 {} 的话，一个恰好叫
      // constructor 的 id 会读到原型上的函数而不是 undefined，那会把一个从没进过
      // 置顶区的会话误认成"上一趟就在跑"。
      var wasById = Object.create(null);
      for (var q = 0; q < prev.length; q++) wasById[prev[q].id] = prev[q].running;
      var cand = -1;
      for (var c = 0; c < next.length; c++) {
        var was = wasById[next[c].id];
        // 认不出（这一趟之前不在置顶区里）就不管：新成员归 24 段管，两段绝不在同
        // 一项上对拉。用户取消置顶又重新置顶的那一项也走这一条——它对 24 段来说
        // 就是新成员，于是自然落到 24 段，本段不需要为它单开一条特殊路径。
        if (was === undefined) continue;
        if (was) continue;                       // 上一趟就在跑：没有状态变化
        if (!next[c].running) continue;          // 这一趟也还没跑
        // 锁顶自己永不当候选：它必须留在 raw[0]，我们只写它后面那一位。
        if (lockSlot.lock && next[c].id === lockSlot.lock) continue;
        cand = c;
        break;                                    // 一次最多一项：下标最小的那一个
      }
      // 这一次没有状态变化（持续 running、会话结束、纯拖拽）：基线认下，这一条升沿
      // 到此为止。会话结束【不回位】，也是靠这里只更新 running 布尔、不记任何位置。
      if (cand < 0) { promoteState.noChange++; promotePrev = next; return; }
      promoteState.changes++;
      var id = next[cand].id;
      var promoteSlot = topmostTargetSlot(cap, ids, id, lockSlot);
      // 已经在【它该落的那一位】上的那一项什么也不做，也不消耗预算：无锁 = 置顶区
      // 最顶，有锁 = 紧跟锁顶之后，新主会话在场时再让一位。
      if (topmostAtSlot(cap, ids, id, promoteSlot)) {
        promoteState.alreadyTop++;
        promotePrev = next;
        promoteState.lastReason = 'already-top';
        return;
      }
      promoteState.lastId = id;
      if (!topmostAutoTopId(id)) {
        promoteState.refused++;
        promotePrev = next;
        promoteState.lastReason = 'not-local-id';
        return;
      }
      // 目标自己过宿主的只读探针。见证行的结论不能借给别的 id（r3 的 w7/w8）。
      var readOnly;
      try { readOnly = !!cap.probe(id, cap.source); } catch (e) { readOnly = true; }
      if (readOnly) {
        promoteState.refused++;
        promotePrev = next;
        promoteState.lastReason = 'readonly-session';
        return;
      }
      var rt = promoteRuntime();
      if (!rt) {
        promoteState.blocked++;
        promoteState.lastReason = 'runtime-unavailable';
        return;
      }
      // 换一个会话 = 新的预算；同一个会话用完就停。
      if (rt.owner !== id) { rt.owner = id; rt.budget = TOPMOST_PROMOTE_MAX; rt.reason = ''; }
      if (rt.budget < 1) {
        promoteState.budget = 0;
        promoteState.exhausted++;
        promoteState.lastReason = 'budget-exhausted';
        return;
      }
      // 与「到最顶」菜单项、红色锁顶按钮、自动到顶同一把闸。谁先拿到谁写，
      // 这一趟另一个放弃（null 意味着零宿主写，不排队）。但【放弃不等于消费】：升沿
      // 留在待办里，闸一空闲的下一趟补上，形状与 24 段让位时留待办同一条。
      var ticket = hostCallTakeTimed(function () {
        promoteState.blocked++;
        promoteState.lastReason = 'host-timeout';
      });
      if (!ticket) {
        promoteState.blocked++;
        promoteState.lastReason = 'gate-unavailable';
        promotePending = { ids: ids.slice(), id: id, tried: false, slot: promoteSlot, lock: lockSlot.lock || '' };
        return;
      }
      promoteState.budget = rt.budget;
      promoteState.calls++;
      promoteState.lastReason = 'calling';
      promotePending = { ids: ids.slice(), id: id, tried: true, slot: promoteSlot, lock: lockSlot.lock || '' };
      var ret;
      try {
        // EXACTLY three arguments, and it is the SAME single write the other three
        // entries use. No index means "append", which is the bug being corrected.
        // 落点：无锁 = 0，锁顶已证实在 raw[0] = 1（锁保持第一，目标紧跟其后）。
        wrote = true;
        ret = cap.fn(id, true, promoteSlot);
      } catch (e) {
        hostCallRelease(ticket);
        promoteState.blocked++;
        promoteState.lastReason = 'call-threw';
        return;
      }
      // A resolved promise means "the host finished handling it", never "it
      // worked": 这里【不】推进基线、也【不】扣预算，落位与否留给下一趟确认。闸由
      // 它自己的结算释放，而且只释放它自己那一张票。
      Promise.resolve(ret).then(function () {
        if (!hostCallRelease(ticket)) return;
        promoteState.lastReason = 'host-returned';
      }, function () {
        if (!hostCallRelease(ticket)) return;
        promoteState.blocked++;
        promoteState.lastReason = 'host-rejected';
      });
    } catch (e) {
      // 任何异常都不许冒到 refresh 上去（用户 2026-10-30）：失败只记 reason。
      promoteState.lastReason = 'tick-threw';
    } finally {
      // 稳态纠正（运行中的置顶会话持续上浮到锁顶之后）：只有在本趟【没有】产生
      // 宿主写的时候才参与。一趟总共最多一次 cap.fn，纠正靠 2.5s tick 收敛。
      //
      // --no-reorder（reorder 开关关掉时）关掉的就是这一条新特性：稳态上浮本身
      // 就是一种重排。上升沿与 auto 段不受它影响（见 promoteReorderAllowed 的注释）。
      if (steadyReady && !wrote && promoteReorderAllowed()) {
        try { promoteSteadyPass(cap, ids, next, lockSlot, activeMeta); }
        catch (e) { promoteState.steadyLastReason = 'steady-threw'; }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 新建对话 / 重新开始对话的本地可见主会话：收到 daemon 的 newMainSessions
  // 后自动置顶到置顶区最上方（有锁顶时紧跟锁顶之后）。
  // -------------------------------------------------------------------------
  // 只走宿主已有的 handlePinSession 三参写点，不搬宿主 DOM，不写数据库，
  // 也不另造行，因此置顶后的状态点、背景色、running/waiting 仍由既有状态链
  // 统一渲染。候选必须同时满足：daemon 载荷可信、id 是本地会话形状、页面
  // 上有实际可见且仍连接的会话行、宿主能力证明可用、非只读。
  // 回执只确认已经真正落到目标槽位的候选；未知、过期、不可见、失败或被闸
  // 挡住的候选一律不确认，等 daemon 下一趟重发。
  var NEW_MAIN_MAX_ATTEMPTS = 3;
  // 失败候选的冷却：冷却后允许新一轮尝试，防止一次瞬时失败把候选永久钉死。
  var NEW_MAIN_FAILED_RETRY_MS = 60 * 1000;
  var newMainState = {
    startedAtMs: 0,
    sequence: -1,
    observedAtMs: 0,
    current: [],
    records: Object.create(null),
    priorityId: '',
    restoreDelivery: undefined,
    stats: {
      payloads: 0, calls: 0, landed: 0, alreadyTop: 0, ignored: 0,
      stale: 0, deferred: 0, refused: 0, failed: 0, lastId: '', lastReason: '',
    },
  };

  function newMainSessionsAccept(payload) {
    // apply() takes this delivery once. Later animation or timer passes cannot
    // reuse the proof even when the last daemon configuration is still cached.
    newMainState.restoreDelivery = payload;
    if (!payload || typeof payload !== 'object') return;
    var started = payload.startedAtMs;
    if (!Number.isSafeInteger(started) || started <= 0) return;
    var st = newMainState;
    if (st.startedAtMs !== started) {
      st.startedAtMs = started;
      st.sequence = -1;
      st.observedAtMs = 0;
      st.current = [];
      st.records = Object.create(null);
      st.priorityId = '';
    }
    if (payload.available !== true || !Array.isArray(payload.candidates)) {
      st.current = [];
      return;
    }
    var observed = payload.observedAtMs;
    if (!Number.isSafeInteger(observed) || observed < started) {
      st.stats.ignored++;
      st.stats.lastReason = 'invalid-payload';
      return;
    }
    if (Number.isSafeInteger(payload.sequence)) {
      if (payload.sequence < 0 || payload.sequence < st.sequence) {
        st.stats.stale++;
        st.stats.lastReason = 'stale-payload';
        return;
      }
      st.sequence = payload.sequence;
    }
    st.observedAtMs = observed;
    var seen = Object.create(null);
    var list = [];
    for (var i = 0; i < payload.candidates.length; i++) {
      var c = payload.candidates[i];
      if (!c || typeof c !== 'object') { st.stats.ignored++; continue; }
      if (!topmostAutoTopId(c.id)) { st.stats.ignored++; continue; }
      if (!Number.isSafeInteger(c.createdAtMs)) { st.stats.ignored++; continue; }
      if (c.createdAtMs < started || c.createdAtMs > observed) {
        st.stats.stale++;
        st.stats.lastReason = 'stale-candidate';
        continue;
      }
      if (seen[c.id]) continue;
      seen[c.id] = true;
      list.push({ id: c.id, createdAtMs: c.createdAtMs });
    }
    for (var rid in st.records) if (!seen[rid]) delete st.records[rid];
    st.current = list;
    st.stats.payloads++;
  }

  function newMainSessionsReceipt() {
    var st = newMainState;
    var ack = [];
    for (var i = 0; i < st.current.length; i++) {
      var rec = st.records[st.current[i].id];
      if (rec && rec.status === 'done') ack.push(st.current[i].id);
    }
    return { startedAtMs: st.startedAtMs, acknowledged: ack };
  }

  // READ ONLY 脱敏快照：newMain() 诊断用，只带白名单字段，不回传标题、消息、token 或数据库内容。
  function newMainSessionsSnapshot() {
    var st = newMainState;
    var records = {};
    for (var id in st.records) {
      var rec = st.records[id];
      records[id] = { status: rec.status, attempts: rec.attempts, reason: rec.reason, awaiting: rec.awaiting };
    }
    var stats = {};
    for (var k in st.stats) stats[k] = st.stats[k];
    return {
      startedAtMs: st.startedAtMs,
      sequence: st.sequence,
      observedAtMs: st.observedAtMs,
      current: st.current.map(function (c) { return { id: c.id, createdAtMs: c.createdAtMs }; }),
      records: records,
      stats: stats,
    };
  }

  function newMainSessionsTick() {
    if (disposed) return;
    var st = newMainState;
    if (!st.current.length) return;
    if (typeof superStartPaused === 'function' && superStartPaused()) {
      st.stats.deferred++;
      st.stats.lastReason = 'paused';
      return;
    }
    var rows = null;
    for (var i = 0; i < st.current.length; i++) {
      var cand = st.current[i];
      var id = cand.id;
      // An explicit super-pin removal for this id owns its ordinary slot.
      if (typeof ordinaryPinRestores !== 'undefined' && ordinaryPinRestores.has(id)) continue;
      var rec = st.records[id];
      if (!rec) {
        rec = st.records[id] = {
          id: id, createdAtMs: cand.createdAtMs, status: 'new',
          attempts: 0, awaiting: false, ticket: null, failedAtMs: 0, reason: '',
        };
      }
      if (rec.status === 'done') continue;
      if (!rows) rows = document.querySelectorAll('[data-session-id]');
      var row = null;
      for (var r = 0; r < rows.length; r++) {
        var el = rows[r];
        if (!el || typeof el.getAttribute !== 'function') continue;
        if (el.getAttribute('data-session-id') !== id) continue;
        if (el.isConnected === false) continue;
        if (!elementIsVisible(el)) continue;
        row = el;
        break;
      }
      if (!row) { rec.reason = 'not-visible'; st.stats.ignored++; continue; }
      var cap = topmostCapability(row);
      if (!cap || !cap.available || !cap.order || !isArray(cap.order) ||
          typeof cap.fn !== 'function' || typeof cap.probe !== 'function') {
        rec.reason = (cap && cap.reason) || 'no-capability';
        if (rec.reason === 'readonly-session') st.stats.refused++;
        else st.stats.deferred++;
        continue;
      }
      var ro;
      try { ro = !!cap.probe(id, cap.source); } catch (e) { ro = true; }
      if (ro) { rec.reason = 'readonly-session'; st.stats.refused++; continue; }
      var lockSlot = topmostLockSlot(cap);
      if (lockSlot.blocked) {
        rec.reason = 'toplock-' + lockSlot.blocked;
        st.stats.deferred++;
        continue;
      }
      // 判位以宿主 order 为唯一真相：一律 RAW 下标，非 session 前缀原地保留，
      // 目标槽 = 前缀长度 + 锁顶偏移。已在目标槽位 = 已应用。新候选即使在置顶
      // 区别处（如宿主把新会话默认插到第 6 位）也要用同一三参写点移到目标槽位；
      // 只有无关会话或非 newMainSessions 候选才不强搬，本函数不遍历它们。
      var ids = [];
      for (var k = 0; k < cap.order.length; k++) {
        var it = cap.order[k];
        if (it && it.type === 'session' && it.id != null) ids.push(String(it.id));
      }
      if (lockSlot.lock && id === lockSlot.lock) {
        // 锁顶已经停在 raw[0]：候选就是它时不能再写一次 slot 1，否则会把锁顶挪走。
        rec.status = 'done';
        rec.reason = 'lock-absorbed';
        st.stats.alreadyTop++;
        st.priorityId = id;
        continue;
      }
      var targetSlot = topmostBaseSlot(cap) + lockSlot.slot;
      if (topmostAtSlot(cap, ids, id, targetSlot)) {
        rec.status = 'done';
        rec.reason = rec.attempts ? 'landed' : 'already-top';
        if (rec.attempts) st.stats.landed++; else st.stats.alreadyTop++;
        st.priorityId = id;
        continue;
      }
      if (rec.status === 'failed') {
        if (rec.failedAtMs <= 0 || st.observedAtMs <= 0 ||
            st.observedAtMs - rec.failedAtMs < NEW_MAIN_FAILED_RETRY_MS) continue;
        rec.status = 'new';
        rec.attempts = 0;
        rec.awaiting = false;
        rec.failedAtMs = 0;
        rec.reason = 'retry-after-ttl';
      }
      if (rec.awaiting) { rec.reason = 'awaiting-host'; st.stats.deferred++; continue; }
      if (hostCallBusy()) { rec.reason = 'host-busy'; st.stats.deferred++; continue; }
      if (rec.attempts >= NEW_MAIN_MAX_ATTEMPTS) {
        rec.status = 'failed';
        rec.failedAtMs = st.observedAtMs || 0;
        rec.reason = 'budget-exhausted';
        st.stats.failed++;
        continue;
      }
      var ticket = hostCallTakeTimed(function () {
        if (rec.ticket !== ticket) return;
        rec.ticket = null;
        rec.awaiting = false;
        rec.reason = 'host-timeout';
        st.stats.failed++;
      });
      if (!ticket) { rec.reason = 'gate-unavailable'; st.stats.deferred++; continue; }
      rec.attempts++;
      rec.awaiting = true;
      rec.ticket = ticket;
      rec.reason = 'sent';
      st.stats.calls++;
      st.stats.lastId = id;
      st.stats.lastReason = 'sent';
      var ret;
      try {
        ret = cap.fn(id, true, targetSlot);
      } catch (e) {
        hostCallRelease(ticket);
        if (rec.ticket === ticket) rec.ticket = null;
        rec.awaiting = false;
        rec.reason = 'call-threw';
        st.stats.failed++;
        continue;
      }
      (function (ticket, rec) {
        Promise.resolve(ret).then(function () {
          if (!hostCallRelease(ticket)) return;
          if (rec.ticket === ticket) {
            rec.ticket = null;
            rec.awaiting = false;
          }
        }, function () {
          if (!hostCallRelease(ticket)) return;
          if (rec.ticket === ticket) {
            rec.ticket = null;
            rec.awaiting = false;
            rec.reason = 'host-rejected';
          }
        });
      })(ticket, rec);
      break;
    }
  }

  // -------------------------------------------------------------------------
  // 到最顶 · 最小主证诊断（只读，不改任何出厂行为，不部署）
  // -------------------------------------------------------------------------
  // 目的只有一个：把"菜单项没出现"分成 nomenu（出厂 rowMenuFiber 没找到菜单
  // fiber）与 nopopup（找到了，但 popupForMenu 没拿到弹层），并说明快照行本身
  // 有没有 react expando、它的 root 离出厂 40 步的上限有多远。
  //
  // 刻意的边界：
  //   1. 不镜像 rowMenuFiber 的子树 DFS、不扫描弹层、不做 current 半证明。
  //      nomenu / nopopup 是在【出厂自己的 return 点】上记的，所以不存在
  //      "诊断自己那份 DFS 算出来的结论"冒充出厂结论的风险。这一条是上一版
  //      探针翻车的地方：那份 DFS 复刻得比出厂宽松，会把出厂的 null 读成
  //      found，进而把真正的 nomenu 报成"菜单找到了"。
  //   2. 不新增任何 topmostReason 写点，不改任何 return、条件或原有函数的调用
  //      次数；重试仍是 0 / 8 / 16，诊断不加重试也不延长窗口。
  //   3. 一次右击最多 3 条 attempt，与出厂的 tries 上限一致。
  //   4. 不含 id、标题、回调源码、token，也不调用任何宿主函数。
  //   5. 【弹层实录是侧信道，不是镜像】。它在出厂 popupForMenu 本来就会走到的
  //      四个出口上各记一笔、在 nearestMenuOwner 本来就会走到的两个出口上各
  //      记一笔 owner 状态：不新增循环、不新增 owner walk、不多求值一次
  //      DOM / fiber / 可见性，也不参与任何判定。它记的是出厂那一次循环里
  //      已经发生过的事，不是诊断自己重算一遍——所以它能说"停在哪道门"，
  //      不能说"为什么停"，也不能说产品返回了什么。
  var TOPMOST_DIAG_MAX_ATTEMPTS = 3;
  var TOPMOST_DIAG_MAX_EARLY = 4;
  var TOPMOST_DIAG_ROOT_SHIPPED = TOPMOST_MAX_ANCESTORS;   // 256，与出厂同一个值
  // The diagnostic's own read-only cap. It MUST stay strictly above the shipped
  // one, or the over-shipped-cap verdict below can never fire and the whole
  // point of reporting the two caps separately is lost.
  var TOPMOST_DIAG_ROOT_EXTENDED = 512;
  var topmostDiag = {
    row: null, chain: 0, gen: 0, capped: false, attempts: [], earlyStop: [],
    popup: null,
  };

  // -------------------------------------------------------------------------
  // 弹层门禁实录（只读，不改任何出厂行为，不部署）
  // -------------------------------------------------------------------------
  // 目的只有一个：把"菜单 fiber 找到了、弹层没拿到"这一次循环的真实分叉逐条
  // 记下来——每个候选停在哪道门、owner 上溯实际走了多远。它只回答"哪道门"，
  // 不回答"为什么"，所以它不新增任何门、不改任何条件、不多求值一次 DOM。
  //
  // 传输只有一个槽 topmostDiag.popup，不走返回值、不走参数：
  //   Open   每次 popupForMenu 先自 guard 清槽，再开一份新 trace 并发布信封
  //   Take   Record 立刻取走信封并清槽，逐个核对归属戳
  //   Copy   只出白名单里的 primitive，非法就整份拒成 null
  // 三个归属戳（chain / gen / attempt）只活在信封里，不进 trace、不进 payload。
  // 归属对不上整份作废：迟到的 trace 绝不能被算到另一次 attempt 头上。
  var TOPMOST_DIAG_POPUP_MAX_CANDIDATES = 4;
  var TOPMOST_DIAG_POPUP_OUTCOMES =
    ['copy', 'no-items', 'owner-mismatch', 'hidden', 'accepted'];
  var TOPMOST_DIAG_POPUP_OWNER_ENDS =
    ['found', 'budget', 'chain-ended', 'no-fiber'];

  function topmostDiagPopupOpen(loopTotal) {
    // 自 guard 无条件清旧槽，且在构造之前：不论后面哪一步抛错，上一次的分叉
    // 都不会被这一次的调用读成当前值。
    try { topmostDiag.popup = null; } catch (e) {}
    try {
      var trace = {
        identityOnly: true, loopTotal: loopTotal, scanned: 0, returned: null,
        forkCopy: 0, forkNoItems: 0, forkOwner: 0, forkHidden: 0,
        accepted: 0, dropped: 0, noRecord: 0, candidates: [],
      };
      topmostDiag.popup = {
        chain: topmostDiag.chain,
        gen: topmostDiag.gen,
        attempt: topmostDiag.attempts.length + 1,
        trace: trace,
      };
      return trace;
    } catch (e) {
      try { topmostDiag.popup = null; } catch (e2) {}
      return null;
    }
  }

  // 每个候选一份全新 record。六个 owner 字段的初值就是 null，含义是"这道门
  // 还没跑到"，不是"跑出来是空"。不写回 trace，所以没有需要清空的暂存，
  // 也没有哪个候选能读到上一个候选的 owner 值。
  function topmostDiagPopupCandidate(tr, i) {
    try {
      if (!tr) return null;
      tr.scanned++;
      return {
        i: i, outcome: 'unknown',
        copy: null, hasItems: null, visible: null,
        ulExpando: null, ownerFound: null, ownerEnd: null,
        hops: null, ownerCap: null,
        ownerIsAlternateOfMenuFiber: null,
      };
    } catch (e) { return null; }
  }

  // 调用点要直接写的字段走这里：copy / hasItems 这两道门本来就没有分叉出口，
  // 它们只在候选真的越过那道门时才是"跑过"。
  function topmostDiagPopupMark(rec, key, value) {
    try { if (rec) rec[key] = value; } catch (e) {}
  }

  // tr 与 rec 都是显式形参：不读槽、不留游标，所以候选 record 只能从循环体自己
  // 的局部变量到达。rec 缺失时丢掉本候选明细并计入 noRecord，不复用也不伪造
  // 任何旧候选；记下来的分叉数只按 kind 累计，与截断无关。
  function topmostDiagPopupFork(tr, rec, kind, copy, hasItems, visible) {
    try {
      if (!tr) return;
      if (kind === 'copy') tr.forkCopy++;
      else if (kind === 'no-items') tr.forkNoItems++;
      else if (kind === 'owner-mismatch') tr.forkOwner++;
      else if (kind === 'hidden') tr.forkHidden++;
      else if (kind === 'accepted') { tr.accepted++; tr.returned = rec ? rec.i : null; }
      if (!rec) { tr.noRecord++; return; }
      rec.outcome = kind;
      if (copy !== null && rec.copy === null) rec.copy = copy;
      if (hasItems !== null && rec.hasItems === null) rec.hasItems = hasItems;
      if (visible !== null && rec.visible === null) rec.visible = visible;
      // 截断只发生在诊断：第 5 个及以后的候选照常参与出厂判定，只是不入表。
      if (tr.candidates.length < TOPMOST_DIAG_POPUP_MAX_CANDIDATES) tr.candidates.push(rec);
      else tr.dropped++;
    } catch (e) {}
  }

  function topmostDiagPopupNum(v) {
    return typeof v === 'number' && isFinite(v) && Math.floor(v) === v;
  }
  function topmostDiagPopupBool(v) {
    return v === true || v === false;
  }
  // 可空字段的读：读抛、非法、缺失一律降成 null。那是"没有这一项"，
  // 不是"这一项是空"，更不是把空当成 0 或 unknown 报上去。
  function topmostDiagPopupNumField(obj, key) {
    var v;
    try { v = obj[key]; } catch (e) { return null; }
    return topmostDiagPopupNum(v) ? v : null;
  }
  function topmostDiagPopupBoolField(obj, key) {
    var v;
    try { v = obj[key]; } catch (e) { return null; }
    return topmostDiagPopupBool(v) ? v : null;
  }
  function topmostDiagPopupEndField(obj, key) {
    var v, i;
    try { v = obj[key]; } catch (e) { return null; }
    for (i = 0; i < TOPMOST_DIAG_POPUP_OWNER_ENDS.length; i++) {
      if (TOPMOST_DIAG_POPUP_OWNER_ENDS[i] === v) return v;
    }
    return null;
  }

  // 逐字段白名单拷贝：没有 Object.assign、没有展开、没有 JSON 克隆，所以
  // 输入对象与它的 getter 一个都不会被带进 payload，输出里也不会出现别名。
  // 不可空字段非法、或读它就抛（冒泡到最外层），整份 trace 拒成 null——
  // 宁可这次没有读数，也不要拿 0 / unknown 冒充一次真实分叉。
  function topmostDiagPopupCopy(trace) {
    try {
      if (!trace || typeof trace !== 'object') return null;
      var list = trace.candidates;
      if (!isArray(list)) return null;
      if (trace.identityOnly !== true) return null;
      if (!topmostDiagPopupNum(trace.loopTotal)) return null;
      if (!topmostDiagPopupNum(trace.scanned)) return null;
      if (!topmostDiagPopupNum(trace.forkCopy)) return null;
      if (!topmostDiagPopupNum(trace.forkNoItems)) return null;
      if (!topmostDiagPopupNum(trace.forkOwner)) return null;
      if (!topmostDiagPopupNum(trace.forkHidden)) return null;
      if (!topmostDiagPopupNum(trace.accepted)) return null;
      if (!topmostDiagPopupNum(trace.dropped)) return null;
      if (!topmostDiagPopupNum(trace.noRecord)) return null;
      var out = {
        identityOnly: true,
        loopTotal: trace.loopTotal,
        scanned: trace.scanned,
        forkCopy: trace.forkCopy,
        forkNoItems: trace.forkNoItems,
        forkOwner: trace.forkOwner,
        forkHidden: trace.forkHidden,
        accepted: trace.accepted,
        dropped: trace.dropped,
        noRecord: trace.noRecord,
        returned: topmostDiagPopupNumField(trace, 'returned'),
        candidates: [],
      };
      for (var i = 0; i < list.length; i++) {
        var rec = list[i];
        if (!rec || typeof rec !== 'object') return null;
        var ri = rec.i, ro = rec.outcome;
        if (!topmostDiagPopupNum(ri)) return null;
        var ok = false;
        for (var k = 0; k < TOPMOST_DIAG_POPUP_OUTCOMES.length; k++) {
          if (TOPMOST_DIAG_POPUP_OUTCOMES[k] === ro) { ok = true; break; }
        }
        if (!ok) return null;
        out.candidates.push({
          i: ri,
          outcome: ro,
          copy: topmostDiagPopupBoolField(rec, 'copy'),
          hasItems: topmostDiagPopupBoolField(rec, 'hasItems'),
          visible: topmostDiagPopupBoolField(rec, 'visible'),
          ulExpando: topmostDiagPopupBoolField(rec, 'ulExpando'),
          ownerFound: topmostDiagPopupBoolField(rec, 'ownerFound'),
          ownerEnd: topmostDiagPopupEndField(rec, 'ownerEnd'),
          hops: topmostDiagPopupNumField(rec, 'hops'),
          ownerCap: topmostDiagPopupNumField(rec, 'ownerCap'),
          ownerIsAlternateOfMenuFiber:
            topmostDiagPopupBoolField(rec, 'ownerIsAlternateOfMenuFiber'),
        });
      }
      return out;
    } catch (e) { return null; }
  }

  // 先把信封抓在手里，再立刻清槽：之后无论下面哪一步抛错，槽里都不会留下
  // 一个可能被下一次 attempt 读到的陈旧信封。
  function topmostDiagPopupTake() {
    var env = null;
    try { env = topmostDiag.popup; } catch (e) { env = null; }
    try { topmostDiag.popup = null; } catch (e) {}
    if (!env || typeof env !== 'object') return null;
    try {
      var chain = env.chain, gen = env.gen, attempt = env.attempt, trace = env.trace;
      if (chain !== topmostDiag.chain) return null;
      if (gen !== topmostDiag.gen) return null;
      if (attempt !== topmostDiag.attempts.length + 1) return null;
      return topmostDiagPopupCopy(trace);
    } catch (e) { return null; }
  }

  // collector 的逐层新建：每条 attempt 都是新对象，它的 popup 又是一份新的深
  // 拷贝（拷贝自己再建一遍 candidates）。它不读 topmostDiag.popup 那个槽，
  // 也不额外扫一次 DOM 或 fiber。
  function topmostDiagAttemptsCopy() {
    var src = topmostDiag.attempts;
    var n = src.length < TOPMOST_DIAG_MAX_ATTEMPTS ? src.length : TOPMOST_DIAG_MAX_ATTEMPTS;
    var out = [], i;
    if (!(n > 0)) n = 0;
    for (i = 0; i < n; i++) {
      var a = src[i];
      if (!a || typeof a !== 'object') { out.push(a); continue; }
      out.push({
        try: a.try, stage: a.stage, chain: a.chain, gen: a.gen,
        popup: topmostDiagPopupCopy(a.popup),
      });
    }
    return out;
  }

  // 每条记录都包在 try/catch 里：诊断一旦抛错，绝不能改变出厂行为。
  //
  // 取数与记账是两个独立的 try：取数炸了（信封陈旧、归属不符、字段非法、
  // getter 抛），popup 降成 null，而这一条 attempt 仍然照记——出厂的 stage 是
  // 主证，不能被诊断自己的故障吃掉。哪个 stage 能带 popup 也是产品事实：
  // 只有 nopopup 与 append 是在 popupForMenu 之后记的。
  function topmostDiagRecord(stage) {
    var popup = null;
    try {
      var taken = topmostDiagPopupTake();   // 每个 stage 都取，顺带清残留槽
      if (stage === 'nopopup' || stage === 'append') popup = taken;
    } catch (e) { popup = null; }
    try {
      if (topmostDiag.attempts.length >= TOPMOST_DIAG_MAX_ATTEMPTS) return;
      topmostDiag.attempts.push({
        try: topmostDiag.attempts.length + 1,
        stage: String(stage || 'unknown'),
        chain: topmostDiag.chain,
        gen: topmostDiag.gen,
        popup: popup,
      });
    } catch (e) {}
  }

  // 重试预算耗尽。它【不是】第 4 条 attempt：把最后一次的真实原因覆盖成
  // 'cap'，恰好会毁掉这个探针存在的理由（nomenu 与 nopopup 的区分），所以
  // 这里只置一个布尔，由读取侧和 attempts 一起读。
  function topmostDiagCapped() { try { topmostDiag.capped = true; } catch (e) {} }

  // 链被掐断：dispose，或被下一次右击接管。它记在【链】上而不是伪造一个
  // try —— 被掐断的那次 attempt 根本没有到达任何门禁。
  function topmostDiagEarlyStop(chain, reason) {
    try {
      if (topmostDiag.earlyStop.length >= TOPMOST_DIAG_MAX_EARLY) return;
      topmostDiag.earlyStop.push({ chain: chain, reason: String(reason || 'unknown') });
    } catch (e) {}
  }

  function topmostDiagStart(row, gen) {
    try {
      topmostDiag.chain = topmostDiag.chain + 1;
      topmostDiag.gen = gen;
      topmostDiag.row = row;
      topmostDiag.capped = false;
      topmostDiag.attempts = [];
      // 新链开槽就清：上一条链的 popupForMenu 分叉不归这一条链。
      topmostDiag.popup = null;
      // earlyStop 跨链保留：它是上一条链被掐断的唯一证据，清掉就查不到了。
    } catch (e) {}
  }

  // 快照行断开即清。必须排在 reapTopmost 的 early return 之前，见调用处。
  function topmostDiagReap() {
    try {
      if (topmostDiag.row && !topmostDiag.row.isConnected) {
        topmostDiag.row = null;
        topmostDiag.attempts = [];
        topmostDiag.capped = false;
        topmostDiag.popup = null;
      }
    } catch (e) {}
  }

  function topmostDiagDispose() {
    try {
      topmostDiagEarlyStop(topmostDiag.chain, 'disposed');
      topmostDiag.row = null;
      topmostDiag.attempts = [];
      topmostDiag.capped = false;
      topmostDiag.popup = null;
    } catch (e) {}
  }

  function topmostDiagNow() {
    try {
      if (typeof performance !== 'undefined' && performance && typeof performance.now === 'function') {
        return performance.now();
      }
    } catch (e) {}
    return Date.now();
  }

  // ---- 以下三个只读助手是本诊断的全部 DOM / fiber 读取面 ------------------
  // expando：只数键并记族名，不取 fiber、不返回任何对象。
  function topmostDiagExpando(row) {
    var n = 0, family = 'none', keys, i;
    try { keys = Object.keys(row); } catch (e) { return { count: 0, family: 'unreadable' }; }
    for (i = 0; i < keys.length; i++) {
      if (keys[i].indexOf('__reactFiber$') === 0) { n++; if (family === 'none') family = 'fiber'; }
      else if (keys[i].indexOf('__reactInternalInstance$') === 0) { n++; if (family === 'none') family = 'internal'; }
    }
    return { count: n, family: n ? family : 'none' };
  }

  // anchor：只数个数 + 两个布尔。出厂 rowMenuFiber 取 querySelector 的第一条，
  // 所以 firstSelf / nearestRow 描述的正是出厂实际走的那一条 anchor。
  function topmostDiagAnchor(row) {
    var out = { count: 0, firstSelf: false, nearestRow: false };
    try {
      if (!row || !row.querySelectorAll) return out;
      var rid = row.getAttribute ? row.getAttribute('data-session-id') : null;
      var as = row.querySelectorAll('[data-shortcut-session-target]');
      out.count = as.length;
      var first = as.length ? as[0] : null;
      if (first) {
        out.firstSelf = first.getAttribute('data-shortcut-session-target') === rid;
        out.nearestRow = !!(first.closest && first.closest('[data-session-id]') === row);
      }
    } catch (e) { out.error = 'anchor-threw'; }
    return out;
  }

  // root：只沿 .return 上溯数深度。零基——出厂 for (a = 0; f && a < 40; a++)
  // 看的是 depth 0..39，所以 root 落在 depth >= 40 时出厂就解析不出来。
  function topmostDiagRootDepth(f0, cap) {
    var d = 0, f = f0;
    while (f && d < cap) {
      if (f.stateNode && f.stateNode.current && typeof f.stateNode.current === 'object') {
        return { d: d, hit: true, exhausted: false };
      }
      f = f.return; d++;
    }
    return { d: d, hit: false, exhausted: !!f };
  }

  function topmostDiagRoot(row) {
    var out = {
      shipped: { cap: TOPMOST_DIAG_ROOT_SHIPPED, depth: -1, hit: false, exhausted: false },
      extended: { cap: TOPMOST_DIAG_ROOT_EXTENDED, depth: -1, hit: false, exhausted: false },
      failureKind: 'no-expando',
    };
    try {
      if (!topmostDiagExpando(row).count) return out;
      var fiber = fiberOf(row);
      if (!fiber) { out.failureKind = 'no-fiber'; return out; }
      var sh = topmostDiagRootDepth(fiber, out.shipped.cap);
      var xt = topmostDiagRootDepth(fiber, out.extended.cap);
      out.shipped.depth = sh.d; out.shipped.hit = sh.hit; out.shipped.exhausted = sh.exhausted;
      out.extended.depth = xt.d; out.extended.hit = xt.hit; out.extended.exhausted = xt.exhausted;
      out.failureKind = sh.hit ? 'ok' : (xt.hit ? 'over-shipped-cap' : (xt.exhausted ? 'root-budget-ended' : 'root-not-found'));
    } catch (e) { out.failureKind = 'threw'; }
    return out;
  }

  // selection：与 api.topmost() 的默认取行顺序一致（置顶优先），只出枚举。
  function topmostDiagSelection() {
    try {
      var sec = document.querySelector('[data-pinned-section]');
      if (sec && sec.querySelector('[data-session-id]')) return 'pinned-first';
      if (document.querySelector('[data-session-id]')) return 'document-first';
    } catch (e) {}
    return 'none';
  }

  function topmostReason(reason) {
    topmostState.lastReason = String(reason || '');
  }

  function fiberOf(node) {
    if (!node) return null;
    var keys;
    try { keys = Object.keys(node); } catch (e) { return null; }
    for (var i = 0; i < keys.length; i++) {
      // __reactProps$ holds props, not a fiber. Only the fiber keys are walked.
      if (keys[i].indexOf('__reactFiber$') === 0 || keys[i].indexOf('__reactInternalInstance$') === 0) {
        var f = node[keys[i]];
        if (f && typeof f === 'object') return f;
      }
    }
    return null;
  }

  function isArray(v) { return Object.prototype.toString.call(v) === '[object Array]'; }

  // The one place that decides "is this the host's handlePinSession?". Kept
  // separate and pure so it can be asserted directly against a fake hook chain.
  function looksLikeHandlePin(hook) {
    if (!hook) return false;
    var ms = hook.memoizedState;
    if (!isArray(ms) || ms.length !== 2) return false;
    var fn = ms[0];
    var deps = ms[1];
    if (typeof fn !== 'function' || fn.length !== 3) return false;
    if (!isArray(deps) || deps.length !== 7) return false;
    if (typeof deps[0] !== 'function') return false;                             // isReadOnlySessionById
    if (!isArray(deps[1])) return false;                                        // currentPinnedItemsOrder
    if (typeof deps[2] !== 'string') return false;                              // conversationSource
    if (!deps[3] || typeof deps[3] !== 'object') return false;                  // pinnedProjectSessionPages
    if (typeof deps[4] !== 'function') return false;                            // mergePinnedItemPayloads
    if (typeof deps[5] !== 'function') return false;                            // removePinnedItemPayload
    if (typeof deps[6] !== 'function') return false;                            // setPinnedItemsOrder
    var src = '';
    try { src = Function.prototype.toString.call(fn); } catch (e) { return false; }
    return src.indexOf('.pinSession') >= 0 && src.indexOf('.getSessionInfo') >= 0;
  }

  function findHandlePins(fiber) {
    var found = [];
    for (var a = 0; fiber && a < TOPMOST_MAX_ANCESTORS; a++) {
      var hook = fiber.memoizedState;
      for (var h = 0; hook && h < TOPMOST_MAX_HOOKS; h++) {
        if (looksLikeHandlePin(hook)) found.push(hook.memoizedState);
        hook = hook.next;
      }
      fiber = fiber.return;
    }
    return found;
  }

  // ---- which half of the double buffered tree are we looking at? ----
  // React only writes __reactFiber$<random> onto a DOM node ONCE, when the node
  // is created. A component that has re-rendered since then has TWO fibers --
  // the current one and its alternate -- and the expando keeps pointing at
  // whichever one existed at mount. Each half carries its OWN hook list, so the
  // stale half's handlePinSession closes over the order array of an older
  // render. Reading it produced two real bugs:
  //   - stale says B is first while live says A is  =>  a real "to top" on B is
  //     short-circuited into a no-op and B never moves;
  //   - stale says B is not first while live says it is  =>  a redundant
  //     pinSession, and the stale closure then setOrder()s an order array built
  //     from the old snapshot, overwriting whatever changed since.
  //
  // So the half is resolved, not guessed. The chain of .return links inside one
  // tree is self-consistent and ends at that tree's own HostRoot fiber, while
  // both halves share ONE FiberRootNode: root.stateNode.current is by
  // definition the current HostRoot. So:
  //   chain top === current            -> the expando gave us the current half
  //   chain top === current.alternate  -> the expando gave us the stale half,
  //                                        and fiber.alternate is its 1:1 pair
  //   anything else / no root reachable-> we cannot prove it, and a capability
  //                                        we cannot prove is not used.
  function currentHostRoot(fiber) {
    var f = fiber;
    for (var a = 0; f && a < TOPMOST_MAX_ANCESTORS; a++) {
      if (f.stateNode && f.stateNode.current && typeof f.stateNode.current === 'object') {
        return f.stateNode.current;
      }
      f = f.return;
    }
    return null;
  }

  function chainTop(fiber) {
    var f = fiber;
    for (var a = 0; f && f.return && a < TOPMOST_MAX_ANCESTORS; a++) f = f.return;
    return f;
  }

  // Returns { fiber: <current half>, reason: '' } or { fiber: null, reason }.
  function currentFiberOf(node) {
    var f0 = fiberOf(node);
    if (!f0) return { fiber: null, reason: 'no-fiber-root' };
    var current = currentHostRoot(f0);
    if (!current) return { fiber: null, reason: 'no-fiber-root' };
    var top = chainTop(f0);
    if (top === current) return { fiber: f0, reason: '' };
    if (current.alternate && top === current.alternate) {
      var pair = f0.alternate;
      // The pair is only accepted once it is itself proven to be in the current
      // tree. A one-sided assumption here is what caused the stale reads.
      if (pair && chainTop(pair) === current) return { fiber: pair, reason: '' };
    }
    return { fiber: null, reason: 'unproven-fiber-tree' };
  }

  // READ ONLY. Nothing here pins, un-pins, clicks or writes; it only reports
  // whether the capability exists and what the host's own order array says.
  // api.topmost() is the same function, so the daemon log and a probe see
  // exactly what the menu item decided.
  function topmostCapability(rowEl) {
    var id = rowEl && rowEl.getAttribute ? rowEl.getAttribute('data-session-id') : null;
    if (!id) return { available: false, reason: 'no-session-row' };
    // Cloud first, and never guessed at: cloud rows carry bare-numeric ids
    // (measured 2026-10-02, 447993841729699) and the pinned order on this
    // machine has only ever held local mvs_ ids, so a cloud "to top" is
    // refused instead of attempted.
    if (/^[0-9]+$/.test(id)) return { available: false, reason: 'cloud-not-provable', id: id };
    var cur = currentFiberOf(rowEl);
    if (!cur.fiber) return { available: false, reason: cur.reason, id: id };
    // Only the current half is searched. The stale half is never merged in and
    // never preferred: it is not "a second opinion", it is an old snapshot.
    var hits = findHandlePins(cur.fiber);
    if (!hits.length) return { available: false, reason: 'no-handle-pin-session', id: id };
    if (hits.length > 1) {
      return { available: false, reason: 'ambiguous-handle-pin-session', id: id, matches: hits.length };
    }
    var entry = hits[0];
    var fn = entry[0];
    var deps = entry[1];
    var order = deps[1];
    var source = deps[2];
    if (source !== 'local') return { available: false, reason: 'source-not-local:' + source, id: id };
    var readOnly = false;
    // The host's own first statement: if (isReadOnlySessionById(e, t)) return;
    // -- it returns silently, so calling it would look like it worked.
    try { readOnly = !!deps[0](id, source); } catch (e) {
      return { available: false, reason: 'readonly-probe-threw', id: id };
    }
    if (readOnly) return { available: false, reason: 'readonly-session', id: id };
    var first = order.length ? order[0] : null;
    // Already at the top? Judged from the host's OWN current order array (the
    // one it loaded from the persisted preference and would persist back), not
    // from anything cached here, because the host rolls its array back on
    // failure and a private cache would happily disagree with it forever.
    // RAW coordinate: the top slot sits after any non-session prefix.
    var rawView = { order: order };
    var alreadyTop = topmostAtSlot(rawView, [], id, topmostBaseSlot(rawView));
    return {
      available: true, reason: alreadyTop ? 'already-top' : 'ok', id: id, source: source,
      alreadyTop: alreadyTop, orderLength: order.length,
      orderFirst: first ? (first.type + ':' + first.id) : '', fn: fn,
      // The host's OWN current order array, the very object the host would
      // persist back. It is returned, not copied and not reinterpreted, and it
      // is only reachable on the branch where the fiber tree, the hook shape,
      // the source and the read-only probe have ALL already been proven -- an
      // unproven row never gets here. The 红色悬停锁顶 button needs it because
      // the host's order is the ONLY truth about where a session really sits;
      // the DOM never is. api.topmost() still does NOT expose it.
      order: order,
      // The host's own read-only predicate, only ever reached on the fully
      // proven branch above. api.topmost() does NOT expose it; it exists so the
      // lock's witness path can ask about a target that is not on screen.
      probe: deps[0],
    };
  }

  // The Dropdown that owns THIS row's menu is a DESCENDANT of the row element,
  // not an ancestor. Read out of the archive on 2026-10-03:
  //
  //  @316711900  return jsxs("div", {"data-session-id": n.id, children: [
  //  @316711700      jsx(B.L, { menu: tv, placement:"bottomLeft",
  //                    trigger:["contextMenu"], open: eY, onOpenChange: tf, ...
  //                    children: jsxs("div", { className:"group relative rounded-lg", ...
  //                      children: [ <button data-shortcut-session-target={n.id}> ...,
  //                                 <div className:"absolute right-1 ...">
  //                                   jsx(B.L, { menu: tv, ... })   <- the hover "..." one
  //  and the ROW COMPONENT's own props (@316702376) are
  //      { session, onActivateSession, ..., onPinSession, onDeleteSession }
  //      -- there is no menu prop in them at all.
  //
  // Walking .return (ancestors) from the row therefore never finds it, and the
  // earlier version of this function did exactly that, so the item was injected
  // into nothing. Two ways in, both anchored on something real:
  //
  //  1. The row's own title button carries data-shortcut-session-target, and it
  //     is rendered INSIDE the contextMenu dropdown's children, so walking up
  //     from it lands on that dropdown and not on the hover "..." dropdown,
  //     which is a sibling.
  //  2. If that button is missing (a build that renders the row differently, or
  //     a row whose menu array is empty), a bounded depth-first walk of the
  //     row's own subtree looks for a dropdown that declares
  //     trigger:["contextMenu"]. Uniqueness is required: two candidates mean we
  //     cannot tell which popup belongs to this row, so nothing is injected.
  function rowMenuFiber(rowEl) {
    if (!rowEl) return null;
    var anchor = rowEl.querySelector ? rowEl.querySelector('[data-shortcut-session-target]') : null;
    if (anchor) {
      var f = fiberOf(anchor);
      for (var a = 0; f && a < TOPMOST_MAX_ANCESTORS; a++) {
        var p = f.memoizedProps;
        if (p && isArray(p.menu) && p.menu.length) return f;
        f = f.return;
      }
      // The anchor existed but nothing above it owns a menu: this row has no
      // right-click menu at all, which is a legitimate host state.
      return null;
    }
    var root = currentFiberOf(rowEl).fiber;
    if (!root) return null;
    var found = null;
    var budget = TOPMOST_MAX_MENU_NODES;
    var stack = [{ fiber: root, depth: 0 }];
    while (stack.length && budget > 0) {
      var item = stack.pop();
      var fb = item.fiber;
      budget--;
      var pr = fb.memoizedProps;
      if (pr && isArray(pr.menu) && pr.menu.length && isContextMenuTrigger(pr.trigger)) {
        if (found) return null;                       // ambiguous -> fail closed
        found = fb;
      }
      if (item.depth >= TOPMOST_MAX_MENU_DEPTH) continue;
      var child = fb.child;
      for (var c = 0; child && c < 16; c++) {
        stack.push({ fiber: child, depth: item.depth + 1 });
        child = child.sibling;
      }
    }
    return found;
  }

  function isContextMenuTrigger(trigger) {
    if (!trigger) return false;
    var list = isArray(trigger) ? trigger : [trigger];
    for (var i = 0; i < list.length; i++) if (String(list[i]) === 'contextMenu') return true;
    return false;
  }

  // The NEAREST ancestor of the popup that owns a menu array. "Nearest" is the
  // whole point: the row's hover "..." dropdown and the contextMenu dropdown are
  // nested inside each other, so a plain "is this popup anywhere under the
  // contextMenu dropdown" test also accepts the hover menu's popup -- and the
  // copy submenu's popup is a further case of the same mistake. The popup that
  // opened for THIS right click is the one whose closest menu owner is the
  // dropdown we bound to the row.
  //
  // rec 与 want 是【可选的诊断侧信道】，只读不判。rec 是【本候选】的 record
  // （不是每次调用共用的暂存），want 是这一次调用要绑定的 menuFiber。
  // 返回类型、循环、返回值集合与调用次数一字未改。
  function nearestMenuOwner(fiber, rec, want) {
    // ulExpando 只在入口写一次，取的就是手里这个 fiber 的有无比：false 是
    // "没有 fiber 可走"，true 是"有"。两个出口都不再改它，所以它不可能
    // 带着上一个候选的值到这里。
    if (rec) { try { rec.ulExpando = !!fiber; } catch (e) {} }
    for (var i = 0; fiber && i < TOPMOST_MAX_ANCESTORS; i++) {
      var p = fiber.memoizedProps;
      if (p && isArray(p.menu) && p.menu.length) {
        if (rec) {
          try {
            // 与未命中出口同一个守卫：入口没记上就不报出口，字段留 null，
            // 绝不伪造一次 found。
            if (rec.ulExpando !== null) {
              rec.ownerFound = true;
              rec.ownerEnd = 'found';
              rec.hops = i;
              rec.ownerCap = TOPMOST_MAX_ANCESTORS;
              // 严格双向：两个方向、非空、互不相同才算配对。单向一律 false。
              // 这是身份旁证，不参与任何放行，也不据此声称哪一半是当前树。
              rec.ownerIsAlternateOfMenuFiber =
                !!(fiber && want && fiber !== want
                  && fiber.alternate === want
                  && want.alternate === fiber);
            }
          } catch (e) {}
        }
        return fiber;
      }
      fiber = fiber.return;
    }
    if (rec) {
      try {
        if (rec.ulExpando !== null) {
          rec.ownerFound = false;
          // 三态判定式逐字就是这一句：走到 null 一律 chain-ended，
          // 绝不写成 budget。
          rec.ownerEnd = (rec.ulExpando === false)
            ? 'no-fiber' : (fiber ? 'budget' : 'chain-ended');
          rec.hops = i;
          rec.ownerCap = TOPMOST_MAX_ANCESTORS;
          rec.ownerIsAlternateOfMenuFiber = null;
        }
      } catch (e) {}
    }
    return null;
  }

  // Can the user actually see this element? getClientRects() is empty for a
  // display:none subtree, which is what a closing rc-trigger overlay and every
  // antd-cached overlay node are. A missing API is treated as NOT visible:
  // the failure direction that matters here is claiming an item is on screen
  // when it is not, because api.topmost().injected is what the daemon log and
  // the operator read.
  function elementIsVisible(el) {
    if (!el) return false;
    if (typeof el.getClientRects !== 'function') return false;
    try { return el.getClientRects().length > 0; } catch (e) { return false; }
  }

  function popupForMenu(menuFiber) {
    var pops = document.querySelectorAll('.ant-dropdown-menu');
    // 一次调用一次实录。开槽/发信封都在 Open 里面，这一行只是把同一份 trace
    // 取回循环体用——没有第二次 querySelectorAll，没有额外的任何求值。
    var __tr = topmostDiagPopupOpen(pops.length);
    for (var i = 0; i < pops.length; i++) {
      var ul = pops[i];
      var __rec = topmostDiagPopupCandidate(__tr, i);
      // The copy submenu is a real menu with the same markup; its popup carries
      // this class (asar@316709202) and it belongs to the parent item.
      if (ul.closest && ul.closest('.mavis-sidebar-copy-popup')) { topmostDiagPopupFork(__tr, __rec, 'copy', true, null, null); continue; }
      // Only ever a menu the host actually rendered items into.
      if (!ul.querySelector('.matrix-menu-item')) { topmostDiagPopupFork(__tr, __rec, 'no-items', false, false, null); continue; }
      // copy / hasItems 这两道门没有分叉出口，可它们跑过了就是跑过了，
      // 在这里如实标上；owner-mismatch 那一种在下面统一收口。
      topmostDiagPopupMark(__rec, 'copy', false); topmostDiagPopupMark(__rec, 'hasItems', true);
      // Exact binding, through the popup's own React parent chain: portals keep
      // it, so the owner of THIS popup has to be the dropdown of THIS row.
      if (nearestMenuOwner(fiberOf(ul), __rec, menuFiber) !== menuFiber) { topmostDiagPopupFork(__tr, __rec, 'owner-mismatch', false, true, null); continue; }
      // Same owner, but not on screen. rc-trigger keeps a closed overlay
      // mounted while its close motion runs and antd caches the node after
      // that, so an item injected here is an item the user will never look at
      // while topmostState.injected reports 1. Skip it and keep looking, so the
      // bounded retry can still find the visible popup of the same owner.
      if (!elementIsVisible(ul)) { topmostReason('popup-hidden'); topmostDiagPopupFork(__tr, __rec, 'hidden', false, true, false); continue; }
      topmostDiagPopupFork(__tr, __rec, 'accepted', false, true, true);
      return ul;
    }
    return null;
  }

  function buildTopmostItem(cap, rowEl, sessionId) {
    var li = document.createElement('li');
    li.className = 'ant-dropdown-menu-item' + (cap.available ? '' : ' opacity-40 cursor-not-allowed');
    li.setAttribute('role', 'menuitem');
    li.setAttribute(TOPMOST_ATTR, cap.available ? '1' : '0');
    if (!cap.available) li.setAttribute('aria-disabled', 'true');
    var inner = document.createElement('div');
    inner.className = 'matrix-menu-item px-2 py-1 flex items-center';
    var box = document.createElement('div');
    box.className = 'relative flex w-full min-w-0 items-center';
    var label = document.createElement('div');
    label.className = 'desktop-text-ui-body flex min-w-0 flex-1 items-center';
    // Appended, never replacing: the host's own items and its dividers stay
    // exactly where they are and stay clickable.
    //
    // The disabled state shows a Chinese reason, never the internal code: the
    // code stays in api.topmost().reason for the daemon log, where an operator
    // reads it, and a user only ever sees prose.
    label.textContent = cap.available ? TOPMOST_LABEL : (TOPMOST_LABEL + '（' + topmostReasonText(cap.reason) + '）');
    box.appendChild(label);
    inner.appendChild(box);
    li.appendChild(inner);
    if (cap.available) {
      // Keyboard reachable. rc-menu drives its own items with roving tabindex
      // and its own key handling, and it only knows about items it rendered,
      // so an appended li is invisible to ArrowDown and ArrowUp. Tab does reach
      // it (the popup is real DOM in an open overlay), so it carries a tabindex
      // and activates on Enter/Space -- the two keys a menu item is expected to
      // answer to. That is Tab reachability, NOT arrow parity with the host's
      // own items: see README 15.8.
      //
      // KNOWN LIMITATION, deliberately not "fixed": the host's rc-menu keeps
      // the roving tabindex and the arrow handling for the items it rendered.
      // An appended li is simply not in that set, so ArrowDown steps over
      // 到最顶 instead of landing on it. Substituting our own arrow handling
      // would mean intercepting keys globally, which is a far worse trade than
      // a keyboard user pressing Tab once.
      li.setAttribute('tabindex', '0');
      li.addEventListener('click', function (ev) { onTopmostActivate(ev, li, rowEl, sessionId); });
      // Exactly one listener, on this node. Nothing is captured, nothing is
      // global, and no key other than Enter/Space is touched -- so Escape still
      // belongs to the host and still closes its menu.
      li.addEventListener('keydown', function (ev) {
        if (!ev) return;
        var k = ev.key;
        var isSpace = (k === ' ' || k === 'Spacebar');
        if (k !== 'Enter' && !isSpace) return;
        // Only a real key press may act. A synthetic dispatch must not be able
        // to pin anything either, and it has no default action to suppress, so
        // the guard comes before everything.
        if (!ev.isTrusted) return;
        // Space's own default action on a focused element is to scroll the
        // nearest scrollable ancestor -- which is exactly the sidebar list, so
        // a keyboard user who activates the item would also scroll the
        // sidebar. Enter has no such default, so it is left alone.
        //
        // preventDefault, never stopPropagation: the host must keep seeing its
        // own key events.
        if (isSpace && ev.preventDefault) { try { ev.preventDefault(); } catch (e) {} }
        onTopmostActivate(ev, li, rowEl, sessionId);
      });
    }
    return li;
  }

  // User-facing wording for the fail-closed reasons. api.topmost().reason keeps
  // the machine code; this map is only ever rendered into the menu item.
  var TOPMOST_REASON_TEXT = {
    'no-handle-pin-session': '当前宿主版本不支持置顶排序',
    'ambiguous-handle-pin-session': '宿主置顶回调不唯一，已停用',
    'unproven-fiber-tree': '无法确认宿主当前渲染树，已停用',
    'no-fiber-root': '无法确认宿主当前渲染树，已停用',
    'readonly-session': '该会话只读，无法置顶',
    'readonly-probe-threw': '只读判定失败，已停用',
    'cloud-not-provable': '云端会话暂不支持置顶排序',
    'no-session-row': '未找到会话行',
    'no-menu-fiber': '该行没有可用的右键菜单',
    'busy': '上一次操作还没结束',
    'toplock-other': '已有会话被锁顶，请先解除',
    // already-top 不是失败，是【已经证明过能力】之后的一个 no-op：capability
    // 一路走到了读出宿主自己的 order[0] 就是这一项才写下它（见 topmostCapability
    // 末尾的 alreadyTop 分支），点击那一支也写下同一个码（见
    // onTopmostActivate）。它以前不在表里，于是 topmostReasonText 落进最下面
    // 那句兜底，daemon 每个 tick 打的 api.topmost().reasonText 就成了"当前宿主
    // 版本不支持置顶排序"——对一个明明可用的会话说宿主不支持置顶排序，等于把
    // "不用做"报成了"做不到"。
    'already-top': '已在置顶区最顶',
    'untrusted-click': '只响应真实点击',
    'row-gone': '会话行已变化',
    'menu-gone': '菜单已关闭',
    'call-threw': '调用宿主失败',
    // r4: the shared gate said no. This is NOT "busy" -- busy means somebody
    // else is mid-call and the user can simply try again in a moment; here the
    // gate itself could not be taken (unusable slot, or another instance), so
    // the wording has to say "we did not write anything" rather than "wait".
    'gate-unavailable': '置顶闸不可用，本次未对宿主做任何写入',
  };
  function topmostReasonText(reason) {
    var r = String(reason || '');
    if (TOPMOST_REASON_TEXT[r]) return TOPMOST_REASON_TEXT[r];
    if (r.indexOf('source-not-local:') === 0) return '非本地视图，暂不支持置顶排序';
    // Unknown code: still a Chinese sentence, never the raw identifier.
    return '当前宿主版本不支持置顶排序';
  }

  // Closing the host's own dropdown. The Dropdown is a CONTROLLED component:
  // its open state lives in the row component, and the prop the host handed it
  // (onOpenChange) is exactly what rc-dropdown calls when a menu item is
  // activated. Calling it with false is therefore the host's own close path,
  // not a synthetic click on one of its items -- deliberately, because
  // dispatching a click on a host menu item would RUN that item (pin, delete,
  // archive). If the prop is missing or throws, the menu simply stays open and
  // that is reported; nothing about the DOM is faked or hidden.
  function closeHostMenu(menuFiber) {
    if (!menuFiber || !menuFiber.memoizedProps) return 'menu-close-unavailable';
    var cb = menuFiber.memoizedProps.onOpenChange;
    if (typeof cb !== 'function') return 'menu-close-unavailable';
    try {
      cb(false);
      return 'menu-closed';
    } catch (e) {
      return 'menu-close-threw';
    }
  }

  function onTopmostActivate(ev, li, rowEl, sessionId) {
    topmostState.clicks++;
    // Only a real user gesture may act. Diagnostics and probes never call this.
    if (!ev || !ev.isTrusted) { topmostState.blocked++; topmostReason('untrusted-click'); return; }
    // One call at a time, across BOTH entry points: see hostGate above.
    if (topmostState.busy || hostCallBusy()) { topmostState.blocked++; topmostReason('busy'); return; }
    if (!li.isConnected) { topmostState.blocked++; topmostReason('menu-gone'); return; }
    // The row must still be the same row. A right click on a row the host has
    // since unmounted (view switch, virtualised scroll) must never end up
    // pinning whatever session took its place.
    if (!rowEl || !rowEl.isConnected || rowEl.getAttribute('data-session-id') !== sessionId) {
      topmostState.blocked++;
      topmostReason('row-gone');
      return;
    }
    // Re-resolved on every activation: the previous call's closure captured the
    // order array of that render, and a re-render means a new one.
    var cap = topLockBlocksTopmost(topmostCapability(rowEl), sessionId);
    if (!cap.available) { topmostState.blocked++; topmostReason(cap.reason); return; }
    // The menu this item lives in, resolved the same way, purely so the host's
    // own close path can be used afterwards.
    var menuFiber = rowMenuFiber(rowEl);
    if (cap.alreadyTop) {
      topmostState.noops++;
      topmostReason('already-top');
      closeHostMenu(menuFiber);
      return;
    }
    // r4: the shared gate is the ONLY thing standing between two injected
    // instances and a concurrent host write, and hostCallTake fails closed --
    // it returns null both when the window slot is unusable and when another
    // instance legitimately holds the ticket. r3 shipped
    //   topmostState.ticket = hostCallTake();  ... ret = cap.fn(...)
    // which ignored that null and called the host anyway, so every fail-closed
    // path in the gate was decorative on this route. A null ticket means NO
    // call: busy must not be left set, calls must not be counted, and cap.fn
    // must not run. The user's exit is unaffected: nothing was in flight, and
    // clicking again after the other instance settles is the whole recovery.
    var ticket = hostCallTakeTimed(function () {
      if (topmostState.ticket !== ticket) return;
      topmostState.busy = false;
      topmostState.ticket = null;
      topmostState.blocked++;
    });
    if (!ticket) {
      topmostState.busy = false;
      topmostState.ticket = null;
      topmostState.blocked++;
      topmostReason('gate-unavailable');
      closeHostMenu(menuFiber);
      return;
    }
    topmostState.busy = true;
    topmostState.ticket = ticket;
    topmostState.calls++;
    topmostState.lastSessionId = sessionId;
    topmostState.lastSource = cap.source;
    topmostReason('calling');
    var ret;
    try {
      // EXACTLY three arguments. A missing or defaulted index makes the host
      // append to the end of the pinned order, which is the opposite of what
      // this item promises.
      ret = cap.fn(sessionId, true, topmostBaseSlot(cap));
    } catch (e) {
      topmostState.busy = false;
      hostCallRelease(ticket);
      topmostState.ticket = null;
      topmostState.blocked++;
      topmostReason('call-threw');
      closeHostMenu(menuFiber);
      return;
    }
    // Closed either way: the gesture happened, and leaving a menu hanging open
    // after the user used it is the confusing outcome. The host owns the
    // outcome and the toast; this says nothing about whether it worked.
    topmostState.lastClose = closeHostMenu(menuFiber);
    // The callback catches its own failures, rolls its own array back and
    // toasts on its own. A resolved promise here means "the host finished
    // handling it", NOT "it worked", so nothing is reported as a success.
    Promise.resolve(ret).then(function () {
      if (!hostCallRelease(ticket)) return;
      if (topmostState.ticket === ticket) {
        topmostState.busy = false;
        topmostState.ticket = null;
      }
      topmostReason('host-returned');
    }, function () {
      if (!hostCallRelease(ticket)) return;
      if (topmostState.ticket === ticket) {
        topmostState.busy = false;
        topmostState.ticket = null;
      }
      topmostReason('host-rejected');
    });
  }

  function buildTopLockMenuItem(cap, rowEl, sessionId) {
    var li = document.createElement('li');
    li.className = 'ant-dropdown-menu-item' + (cap.available ? '' : ' opacity-40 cursor-not-allowed');
    li.setAttribute('role', 'menuitem');
    li.setAttribute(TOPLOCKMENU_ATTR, cap.available ? '1' : '0');
    if (!cap.available) li.setAttribute('aria-disabled', 'true');
    var inner = document.createElement('div');
    inner.className = 'matrix-menu-item px-2 py-1 flex items-center';
    var box = document.createElement('div');
    box.className = 'relative flex w-full min-w-0 items-center';
    var label = document.createElement('div');
    label.className = 'desktop-text-ui-body flex min-w-0 flex-1 items-center';
    label.textContent = cap.available
      ? TOPLOCKMENU_LABEL
      : (TOPLOCKMENU_LABEL + '（' + topLockMenuReasonText(cap.reason) + '）');
    box.appendChild(label);
    inner.appendChild(box);
    li.appendChild(inner);
    if (cap.available) {
      // Keyboard reachable, exactly as 到最顶 is: tabindex plus Enter/Space,
      // with the same isTrusted guard. The known ArrowDown limitation belongs to
      // rc-menu's roving tabindex and applies to this item identically; see the
      // long comment in buildTopmostItem rather than restating it here.
      li.setAttribute('tabindex', '0');
      li.addEventListener('click', function (ev) { onTopLockMenuActivate(ev, li, rowEl, sessionId); });
      li.addEventListener('keydown', function (ev) {
        if (!ev) return;
        var k = ev.key;
        var isSpace = (k === ' ' || k === 'Spacebar');
        if (k !== 'Enter' && !isSpace) return;
        if (!ev.isTrusted) return;
        // preventDefault, never stopPropagation: Space's own default action
        // scrolls the nearest scrollable ancestor, which is the sidebar.
        if (isSpace && ev.preventDefault) { try { ev.preventDefault(); } catch (e) {} }
        onTopLockMenuActivate(ev, li, rowEl, sessionId);
      });
    }
    return li;
  }

  // The menu's own entry into the lock machine. NOT onTopLockActivate: that one
  // requires the node it is handed to BE the red button, and a menu item never
  // is one -- a row whose hover cluster we cannot identify never gets a button,
  // and the menu is then the only way in. The two entries share the gate, the
  // store, the budget, the generation and the single host write, and they differ
  // in exactly three things: the event, the node, and the isTrusted wording.
  function onTopLockMenuActivate(ev, li, rowEl, sessionId) {
    topLockState.clicks++;
    // Only a real user gesture. Written as an explicit !== true so this is not a
    // second copy of the red button's guard text (the offline mutation harness
    // pins that one to exactly one site).
    if (!ev || ev.isTrusted !== true) { topLockState.blocked++; topLockReason('untrusted-click'); return; }
    if (disposed) return;
    // No preventDefault and no stopPropagation here, exactly as in
    // onTopmostActivate: a click inside the host's open overlay does not
    // activate the row and does not re-open the host's own menu, so there is
    // nothing of ours to suppress and nothing of the host's to intercept. The
    // host keeps closing its own dropdown through its own onOpenChange.
    if (!li || !li.isConnected) { topLockState.blocked++; topLockReason('menu-gone'); return; }
    // The row must still be the same row: a right click on a row the host has
    // since recycled must never end up locking whatever session took its place.
    if (!rowEl || !rowEl.isConnected || rowEl.getAttribute('data-session-id') !== sessionId) {
      topLockState.blocked++;
      topLockReason('row-gone');
      return;
    }
    // Releasing the current target takes precedence over capability and over the
    // gate, exactly as it does on the red button: it is the user's way out and
    // it is a purely local write.
    var isTarget = !!topLockState.intentId && sessionId === topLockState.intentId;
    if (isTarget) {
      topLockReleaseTarget();
      return;
    }
    return topLockArmIntent(rowEl, sessionId);
  }

  // One implementation for both entries, from the capability re-resolution to
  // the single host write, lives in the lock block next to onTopLockActivate --
  // see topLockArmIntent there. Two copies of it would eventually disagree about
  // the one question that matters ("may we still write the host after a failed
  // store?"), and they would disagree in the dangerous direction.

  function clearTopLockMenuItem() {
    var items = document.querySelectorAll('li[' + TOPLOCKMENU_ATTR + ']');
    for (var i = 0; i < items.length; i++) items[i].remove();
  }

  // Injected at the SAME point as 到最顶 and immediately after it, so the two
  // entries are one pair in one menu. Appended, never replacing: the host's own
  // items and its dividers stay exactly where they are and stay clickable.
  // Uniqueness is per attribute, so re-injecting a chain that is retried finds
  // what is already there instead of stacking a second copy.
  function ensureTopLockMenuItem(ul, rowEl, sessionId) {
    if (!ul) return null;
    var existing = ul.querySelector('li[' + TOPLOCKMENU_ATTR + ']');
    if (existing) return existing;
    var li = buildTopLockMenuItem(topmostCapability(rowEl), rowEl, sessionId);
    ul.appendChild(li);
    topmostState.lockInjected = 1;
    return li;
  }

  // Keep rc-menu's item, icon, focus and React handlers intact. Only the
  // original label text and activation of this particular popup are borrowed.
  var superMenu;
  function clearSuperMenu() {
    var m = superMenu;
    if (!m) return;
    superMenu = null;
    if (m.until) window.clearTimeout(m.timer);
    document.removeEventListener('click', onSuperMenuAction, true);
    document.removeEventListener('keydown', onSuperMenuAction, true);
    if (m.add) m.add.remove();
    else if (m.label.textContent === m.text) m.label.textContent = m.original;
  }

  function superMenuSource(row, id, owner) {
    return row.isConnected && row.getAttribute('data-mmx-super-source') === id &&
      row.closest('[data-pinned-section]') && superIds.indexOf(id) >= 0 &&
      superSource(id) === row && rowMenuFiber(row) === owner;
  }

  function canPromote(row, id, owner) {
    var star = typeof superButtons !== 'undefined' && superButtons.get(row);
    return star && !star.disabled && star.isConnected && row.contains(star) && star.getAttribute('data-mmx-super-toggle') === id &&
      bucketsOf(row) === id && row.closest('[data-pinned-section]') && superTarget(row) &&
      superIds.indexOf(id) < 0 && rowMenuFiber(row) === owner;
  }

  function bindSuperMenu(ul, row, id, owner, fromSuper) {
    if (!(fromSuper ? superMenuSource : canPromote)(row, id, owner)) return;
    var labels = ul.querySelectorAll('.matrix-menu-item');
    for (var i = 0; i < labels.length; i++) {
      var label = labels[i], item = label.closest('.ant-dropdown-menu-item');
      if (!item || label.textContent.trim() !== '取消置顶') continue;
      // Descend through wrappers without replacing any host elements.
      while (label.childNodes.length) {
        label = Array.from(label.childNodes).find(function (n) { return n.textContent && n.textContent.trim() === '取消置顶'; });
        if (!label) return;
      }
      var original = label.textContent, text = original.replace('取消置顶', '取消超级置顶');
      superMenu = { ul: ul, row: row, id: id, owner: owner, item: item, label: label, original: original, text: text };
      if (fromSuper) label.textContent = text;
      else {
        var add = superMenu.add = document.createElement('li');
        add.className = 'ant-dropdown-menu-item';
        add.setAttribute('role', 'menuitem');
        add.setAttribute('tabindex', '0');
        var inner = document.createElement('div');
        inner.className = 'matrix-menu-item px-2 py-1 flex items-center desktop-text-ui-body';
        inner.textContent = '加入超级置顶';
        add.appendChild(inner);
        ul.appendChild(add);
      }
      document.addEventListener('click', onSuperMenuAction, true);
      document.addEventListener('keydown', onSuperMenuAction, true);
      return;
    }
  }

  // React may replace the whole portal, item or text before the next frame.
  // Resolve the current popup before treating a click as an outside dismissal.
  function refreshSuperMenu() {
    var m = superMenu;
    if (!m) return;
    var ul = popupForMenu(m.owner);
    if (m.add && !canPromote(m.row, m.id, m.owner)) return clearSuperMenu();
    // A portal replacement can span frames. Only a detached popup gets a
    // short grace period. The existing page observer notices its replacement.
    if (m.until && Date.now() >= m.until) return clearSuperMenu();
    if (!ul && !m.ul.isConnected && (m.add || superMenuSource(m.row, m.id, m.owner))) {
      if (!m.until) {
        m.until = Date.now() + 250;
        m.timer = window.setTimeout(function () { if (superMenu === m) clearSuperMenu(); }, 250);
      }
      return m;
    }
    if (!m.until && ul === m.ul && ul.contains(m.item) && m.item.contains(m.label) &&
        (m.add ? ul.contains(m.add) && m.label.textContent === m.original : m.label.textContent === m.text)) return m;
    clearSuperMenu();
    if (ul && (m.add || superMenuSource(m.row, m.id, m.owner))) tryInjectTopmost(m.row, m.id, !m.add);
    return superMenu;
  }

  function onSuperMenuAction(ev) {
    var m = refreshSuperMenu();
    if (!m) return;
    if (ev.isTrusted && (ev.key === 'Escape' || (ev.type === 'click' && !m.ul.contains(ev.target)))) {
      clearSuperMenu();
      return;
    }
    if (m.until) return;
    if (ev.type === 'keydown' && ev.key !== 'Enter' && ev.key !== ' ' && ev.key !== 'Spacebar') return;
    if (!(m.add || m.item).contains(ev.target)) return;
    if (m.add && ev.type === 'keydown' && document.activeElement !== m.add) return;
    // Capture before React's delegated click and rc-menu's keyboard handler.
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (!ev.isTrusted || disposed || ev.repeat) return;
    if (!m.add && !superMenuSource(m.row, m.id, m.owner)) return;
    clearSuperMenu();
    closeHostMenu(m.owner);
    if (m.add) addSuperPin(m.id);
    else removeSuperPin(m.id);
  }

  function clearTopmostItems() {
    var items = document.querySelectorAll('li[' + TOPMOST_ATTR + ']');
    for (var i = 0; i < items.length; i++) items[i].remove();
    topmostNode = null;
    topmostState.injected = 0;
  }

  function tryInjectTopmost(row, sessionId, fromSuper) {
    var menuFiber = rowMenuFiber(row);
    if (!menuFiber) {
      topmostDiagRecord('nomenu');
      topmostReason('no-menu-fiber');
      return false;
    }
    var ul = popupForMenu(menuFiber);
    if (!ul) {
      topmostDiagRecord('nopopup');
      return false;
    }
    var id = sessionId || row.getAttribute('data-session-id');
    if (!superMenu) bindSuperMenu(ul, row, id, menuFiber, fromSuper);
    var cap = topLockBlocksTopmost(topmostCapability(row), id);
    topmostReason(cap.reason);
    var existing = ul.querySelector('li[' + TOPMOST_ATTR + ']');
    if (existing) {
      topmostNode = existing;
      topmostState.injected = 1;
      // The pair is one unit: a chain that is retried must end up with BOTH
      // entries, and never with two copies of either.
      ensureTopLockMenuItem(ul, row, id);
      topmostDiagRecord('append');
      return true;
    }
    var li = buildTopmostItem(cap, row, id);
    ul.appendChild(li);
    topmostNode = li;
    topmostState.injected = 1;
    // Immediately after 到最顶, from the same injection point. The lock entry is
    // NOT gated on the lock's mutual exclusion: replacing the current lock target
    // is exactly what that item is for.
    ensureTopLockMenuItem(ul, row, id);
    topmostDiagRecord('append');
    return true;
  }

  function dropTopmostTimer(id) {
    var i = topmostTimers.indexOf(id);
    if (i >= 0) topmostTimers.splice(i, 1);
  }

  // Host rows: capture phase, observation only. No preventDefault, no stopPropagation, no
  // interception of the host's own right click handling. The host opens the
  // menu from the same event, so the popup does not exist yet while we are
  // still in the capture phase; the bounded watch below is what finds it, and
  // every attempt re-checks the row, so a view switch in between fails closed
  // instead of injecting into somebody else's menu.
  //
  // RETARGETING. Two things can change under a chain that is already running:
  // the user right clicks a different row, and the host reuses one DOM node
  // for a different session.
  //
  // Two independent defences, and the honest order is: cancellation first,
  // generation second.
  //
  //   1. Cancelling the pending timers. A timer that is still QUEUED and has
  //      not run is cancellable by clearTimeout, so when this works it is
  //      normally enough on its own.
  //   2. The generation counter, as defence in depth. It does not depend on the
  //      cancellation having been registered, on the id still being in
  //      topmostTimers, or on it having taken effect before the callback ran.
  //      It is bumped the moment a new chain starts and compared first thing
  //      in every attempt, so a chain that is already running when its
  //      successor arrives does nothing at all, however it was scheduled.
  //
  // This is deliberately NOT a claim that a queued timer is un-cancellable --
  // it is not. It is a second, independent gate so that a bug in (1) cannot
  // turn into an item injected into a menu the user has already moved on from.
  function onContextMenu(ev) {
    // The forwarded event passes document capture again on its way to React.
    if (disposed || (ev && ev === onContextMenu.forwarded)) return;
    // Any previous item goes first, whatever happened to its menu. Both entries:
    // the lock item carries its own attribute, so it needs its own sweep.
    clearTopmostItems();
    clearTopLockMenuItem();
    if (!ev || !ev.isTrusted) return;
    clearSuperMenu();
    var t = ev.target;
    var row = t && t.closest ? t.closest('[data-session-id]') : null;
    var main, forwarded;
    if (!row) {
      var item = t && t.closest && t.closest('[data-mmx-super-id]');
      if (!item || !superPanel || item.parentElement !== superPanel) return;
      var id = item.getAttribute('data-mmx-super-id');
      if (superItems.get(id) !== item || superIds.indexOf(id) < 0) return;
      row = superSource(id);
      main = superTarget(row);
      if (!main || superDrag) return;
      forwarded = new MouseEvent('contextmenu', ev);
      ev.preventDefault();
      ev.stopPropagation();
    }
    // 上一条链还有排队 timer 就被接管 = 它被掐断了。这是"被掐断"的唯一真实
    // 证据，必须记在 topmostDiagStart 清空 attempts 之前。observation only.
    var hadPending = topmostTimers.length > 0;
    // 上一条 watch 先拆，再谈新链。顺序是刻意的：观察器是挂在 document 上的
    // 【长驻监听】，比一个排队 timer 危险得多，所以它必须排在"取消排队"这一步
    // 之前被处理掉，而不是依赖后面那个 clearTimeout 循环（那个循环只认
    // topmostTimers 里的 id，认不了一个观察器）。
    stopTopmostWatch(topmostWatch);
    for (var ct = 0; ct < topmostTimers.length; ct++) {
      try { window.clearTimeout(topmostTimers[ct]); } catch (e) {}
    }
    topmostTimers.length = 0;
    if (hadPending) topmostDiagEarlyStop(topmostDiag.chain, 'superseded');
    var gen = ++topmostGeneration;
    // Snapshot the identity NOW rather than re-reading it inside the attempt:
    // a row element that is still connected can already be showing a
    // different session, and re-reading would silently retarget the chain at
    // whatever the host put there in the meantime.
    var sessionId = row.getAttribute('data-session-id');
    topmostDiagStart(row, gen);
    startTopmostWatch(row, sessionId, gen, !!forwarded);
    if (forwarded) {
      onContextMenu.forwarded = forwarded;
      try { main.dispatchEvent(forwarded); }
      finally { onContextMenu.forwarded = null; }
      // A cached popup may reopen without a childList mutation.
      if (topmostWatch && gen === topmostGeneration && row.isConnected && row.getAttribute('data-session-id') === sessionId &&
          tryInjectTopmost(row, sessionId, true)) stopTopmostWatch(topmostWatch);
    }
  }

  // 唯一的一个收工点。观察器、click 监听、排队 timer、模块槽位都在这里清，
  // 所以"这个功能不会留下常驻观察器"这句话是关于【一个函数】的陈述，而不是
  // 关于散在六个出口上的一句承诺。幂等：已经停过的 watch 再停一次什么都不做。
  //
  // 六个调用点，全部在这里收口：注入成功、重试预算用尽、nudge 预算用尽、过了
  // 总时限、行没了或换了身份，以及被新的右击 / 关闭 / dispose 接管。
  //
  // 它【不】动 topmostGeneration。代次是"让一条还在跑的链自己失效"的令牌，
  // 只由真正的接管事件推进（新的右击、菜单关闭、dispose），不由一次正常收工
  // 推进。把两件事混在一起会让"代次这道门还在不在"这个问题再也测不出来。
  function stopTopmostWatch(w) {
    if (!w || w.stopped) return;
    w.stopped = true;
    if (w.obs) {
      var ob = w.obs;
      w.obs = null;                      // clear BEFORE disconnect: a callback
      try { ob.disconnect(); } catch (e) {}   // that re-enters finds nothing
    }
    if (w.onDismiss) {
      try { document.removeEventListener('click', w.onDismiss, true); } catch (e) {}
      w.onDismiss = null;
    }
    if (w.timer) {
      var tid = w.timer;
      w.timer = 0;
      dropTopmostTimer(tid);
      try { window.clearTimeout(tid); } catch (e) {}
    }
    if (topmostWatch === w) topmostWatch = null;
  }

  // 菜单被关掉了。宿主在下一次 click 时收掉自己的弹层，所以那一发 click 就是
  // "这个菜单不会再出现了"的证据 —— 这时候继续挂着观察器只剩内存和开销。
  // 捕获阶段、观察性质：不 preventDefault、不 stopPropagation。
  //
  // 代次在这里也要推进：一条已经被关掉的链，任何还在路上的回调都必须立刻
  // 无效，而这一条与"被新的右击接管"是同一类事件。
  function onTopmostMenuDismissed() {
    if (!topmostWatch) return;
    topmostGeneration++;
    stopTopmostWatch(topmostWatch);
  }

  // 这一次右击的整个探测窗口。两条互相独立的路，各自有界，共用同一个 attempt
  // 和同一套身份/代次门禁：
  //
  //   路 1 · 事件：观察器挂在 document 上，弹层挂载的那个微任务就重试一次。
  //          它【不】消耗重试预算（否则 React 自己挂菜单的那一批变更会把预算
  //          一次烧光），因此有独立的 nudge 上限和总时限。
  //   路 2 · 时间：TOPMOST_RETRY_DELAYS 逐级拉长的重试表。观察器不存在时
  //          （老宿主、被换掉的全局）这条路自己就能把菜单找到。
  //
  // 归属判定一条都没有放松：两条路都只调 tryInjectTopmost，而 tryInjectTopmost
  // 只调 popupForMenu，popupForMenu 里那个 nearestMenuOwner(...) !== menuFiber
  // 一字未改。观察器收到的是"文档变了"这一个事实，它不携带任何归属信息。
  //
  // attempt 里【没有】w.stopped 这一道：定时器回调能被取消，能取消它的就是
  // stopTopmostWatch；那条"已经出队、clearTimeout 够不着"的回调靠的是代次。
  // 两道门各管一段，混在一起就等于把其中一道变成没人测的装饰。
  function startTopmostWatch(row, sessionId, gen, fromSuper) {
    var w = { gen: gen, obs: null, timer: 0, tries: 0, nudges: 0, stopped: false, onDismiss: null, startedAt: Date.now() };
    topmostWatch = w;
    var arm = function (delay) {
      var id = window.setTimeout(function () {
        w.timer = 0;
        dropTopmostTimer(id);
        attempt(false);
      }, delay);
      w.timer = id;
      topmostTimers.push(id);
    };
    var attempt = function (fromNudge) {
      if (disposed) { stopTopmostWatch(w); return; }
      if (gen !== topmostGeneration) { stopTopmostWatch(w); return; }   // superseded chain
      // 总时限。走到这一行说明"这一拍还在跑"，所以它既能救 observer 也能救
      // 定时器链；两条路都在下面同一处出口。
      //
      // 这里【不】写 topmostReason：截止时间到期的含义是"不再往下看了"，而不是
      // "没找到菜单"这个已经由上一次 attempt 如实记下的事实。理由词表一个字都
      // 不动（见 test-topmost-diag 的 W15b），掐断的原因走 earlyStop 那条链级
      // 侧信道，运维看得见是哪一道上限先到。
      if (Date.now() - w.startedAt > TOPMOST_WATCH_DEADLINE) {
        topmostDiagEarlyStop(topmostDiag.chain, 'deadline');
        stopTopmostWatch(w);
        return;
      }
      if (fromNudge) w.nudges++; else w.tries++;
      if (w.nudges > TOPMOST_MAX_NUDGES) { stopTopmostWatch(w); return; }
      // Every attempt re-checks the row. A view switch, a recycled node or an
      // unmount between the right click and the popup all fail closed here
      // instead of injecting into somebody else's menu.
      if (!row.isConnected) {
        topmostDiagRecord('connected'); topmostReason('row-gone'); stopTopmostWatch(w); return;
      }
      if (row.getAttribute('data-session-id') !== sessionId) {
        topmostDiagRecord('retarget'); topmostReason('row-retargeted'); stopTopmostWatch(w); return;  // same node, new session
      }
      if (tryInjectTopmost(row, sessionId, fromSuper)) { stopTopmostWatch(w); return; }
      // The schedule is spent: report the same reason the old 3-try chain
      // reported, so the diagnostic vocabulary does not change with the budget.
      if (w.tries >= TOPMOST_RETRY_DELAYS.length) { topmostDiagCapped(); topmostReason('menu-not-found'); stopTopmostWatch(w); return; }
      // A nudge does NOT re-arm the schedule: the schedule is already running,
      // and re-arming it on every DOM change is how a repainting page would
      // keep this alive forever.
      if (fromNudge) return;
      arm(TOPMOST_RETRY_DELAYS[w.tries]);
    };
    // The observer is an accelerator, never the only path: if the host has no
    // MutationObserver, or the global was replaced, the schedule above is still
    // there on its own. Read off the window object rather than off a bare
    // global, so the page is not silently dependent on an embedding context
    // that may not have it.
    var MO = window.MutationObserver;
    if (typeof MO === 'function') {
      try {
        w.obs = new MO(function () { if (!w.stopped) attempt(true); });
        var target = document.body || document.documentElement;
        if (target) w.obs.observe(target, { childList: true, subtree: true });
        else w.obs = null;
      } catch (e) { w.obs = null; }
    }
    // The dismissal listener's lifetime is the watch's lifetime, and not one
    // beat longer: registered here, removed in stopTopmostWatch. A listener left
    // on the document forever is the same leak as an observer left attached.
    w.onDismiss = onTopmostMenuDismissed;
    try { document.addEventListener('click', w.onDismiss, true); } catch (e) { w.onDismiss = null; }
    arm(TOPMOST_RETRY_DELAYS[0]);
  }

  // The host unmounts the popup on close, which takes our item with it; this
  // only keeps the reported count honest between menus. A HIDDEN item counts
  // as gone: the node can stay connected inside a closing or cached overlay
  // and reported 1 would be a claim the user can see nothing of.
  function reapTopmost() {
    // 诊断快照先清，且必须排在下面的 early return 之前：那一退是关于菜单项
    // 可不可见的，与"快照行还在不在"无关，让它挡住清理会让快照永远挂着。
    topmostDiagReap();
    refreshSuperMenu();
    if (!topmostNode) return;
    if (topmostNode.isConnected && elementIsVisible(topmostNode)) return;
    topmostNode = null;
    topmostState.injected = 0;
  }

  function restorePinnedMore(stats) {
    if (pinnedMoreState.want === null) {
      // Lazy re-read while undecided: lets a seeded key take effect without a
      // re-injection. Once the user has actually clicked, want is decided and
      // the stored value is never consulted again.
      try {
        var lazy = localStorage.getItem(PINNED_MORE_KEY);
        pinnedMoreState.want = lazy === '1' ? true : (lazy === '0' ? false : null);
      } catch (e) {}
    }
    if (pinnedMoreState.want !== true) return;
    var f = pinnedTruncButton();
    if (!f || f.kind !== 'expand') return;
    if (!f.btn.getClientRects().length) return; // hidden leftover, never click
    f.btn.click(); // synthetic -> isTrusted=false -> cannot re-enter the memory
    pinnedMoreState.restored++;
    if (stats) stats.pinnedMoreRestored = pinnedMoreState.restored;
  }

  function onPinnedMoreClick(ev) {
    if (!ev || !ev.isTrusted) return; // our own restore click is synthetic
    var t = ev.target;
    var b = t && t.closest ? t.closest('button,[role="button"]') : null;
    if (!b) return;
    // Same classifier the restore uses, so the memory and the restore can never
    // disagree about which button this is. Identity is then checked against the
    // button the restore itself would have picked, which closes the last gap:
    // a session row titled 「更多」 classifies as null above, and a control that
    // merely LOOKS like ours in some other corner of the section is not it.
    var kind = classifyPinnedButton(b);
    if (!kind) return;
    var f = pinnedTruncButton();
    if (!f || f.btn !== b) return;
    rememberPinnedMore(kind === 'expand');
  }

  var handler = function () { scheduleApply(); };
  window.addEventListener('mavis:status-refresh', handler);
  // Capture phase: must observe the user's real click before any host handler
  // can stopPropagation it away. Only isTrusted clicks update the memory.
  document.addEventListener('click', onPinnedMoreClick, true);
  // Observation only -- nothing is prevented, stopped or replaced here.
  document.addEventListener('contextmenu', onContextMenu, true);
  document.addEventListener('contextmenu', onSideChatContextMenu, true);
  // NOTE: the menu watch's own click listener is NOT registered here. It is
  // registered by startTopmostWatch and removed by stopTopmostWatch, so its
  // lifetime is exactly the watch's lifetime. A document-level listener owned
  // by the module would outlive every watch by the lifetime of the page.

  // ---------------------------------------------------------------------
  // 红色悬停锁顶 · 单会话持续锁顶（2026-10-03 离线实现，本轮未部署）
  // ---------------------------------------------------------------------
  // 授权范围只有两件事：自有 localStorage 里存【一个】会话 id 的锁意图，
  // 以及在宿主可信 order 上做【有界】的后台维持。写宿主仍然只有唯一那一个
  // 三参回调 handlePinSession(id, true, 0)：没有 props 路径、没有 togglePin、
  // 没有备用接口，也绝不 insertBefore 宿主自己的置顶 DOM。
  //
  // 三条必须分开的真相，本文件任何一处都不允许把它们混为一谈：
  //   1. 锁意图   —— localStorage['mmxStatusTopLockV1'] = {version,source,id}
  //   2. 宿主位置 —— 唯一真相是宿主自己那份 pinned order；DOM 从来不是证据
  //   3. Promise  —— 只表示"宿主处理完了"，绝不表示"它成功了"
  //
  // ---- 宿主行内适配器 -------------------------------------------------
  // 2026-10-03 从 app.asar 精确核实（原始 asar 字节偏移 + in-file 偏移）：
  // 六处渲染点、两个 query 消费者，共 8 个 data-session-id。本功能【只支持
  // 有证据的那一处】：
  //
  //   site 3 · tf normal  asar@316713062 / in-file 34690
  //     · 唯一带 data-shortcut-session-target 的一行（asar@316713585）
  //     · 悬停绝对条 asar@316712166 / in-file 33795
  //       class="absolute right-1 top-1/2 -translate-y-1/2 z-[1]"
  //     · 条内的 children 会被 e4(sessionId, children) 在 rename / hint 时
  //       整个替换，所以按钮必须靠自己的属性与代次重新长出来，而不是记住位置
  //     · 条内原本只有：eo（cron 计划任务会话 td span，或 IM 会话 tu span，
  //       不是 pin）、!M&&!ed&&ev（6px 未读点 span，不是两个按钮）、
  //       tw（hidden group-hover:block 里的 B.L/menu，button 带
  //       data-pinned-no-drag 与 data-sidebar-keep-open，w-8 h-8）
  //     · 标题 class asar@316713466 / in-file 35095：
  //       min-w-0 flex-1 transition-all + 三选一的 mr-* 组合，hover 时另有
  //       group-hover:mr-[60px] / group-focus-within:mr-[60px]
  //
  // 明确【不支持】，且不去改造它：
  //   site 1 · project  915.a83017ebab649880.js@313469383，另一套行壳
  //             (rounded-xl p-3 gap-6) + 自带 onMouseEnter/Leave + 独立列表，
  //             本项目显式不支持改造这个独立列表
  //   site 2/4 · rename asar@316706896 / @316822001，行内是 input，没有悬停条
  //   site 5 · i$ pinned asar@316823451，悬停条 right-0.5 + unpin/menu，无 anchor
  //   site 6 · iK recent asar@316838035，悬停条 right-0.5 z-[1] flex w-[60px]，
  //             pin/unpin(g.eL/qQ)，无 anchor
  //   archived   asar@316714271 h30 w60 换掉 pin+archive，不支持注入
  //
  // 5/6 之所以也不支持：标题（也就是要扩 reserve 的那个元素）在没有 anchor 的
  // 两处无法唯一识别。"唯一识别 strip 与 title，认不出就拒绝"是本适配器的
  // 硬规则，不是一个可以绕过的小限制。
  // 宿主行内适配器，2026-10-03 从 app.asar 精确核实。
  // 关键坐标（原始 asar 字节偏移 + in-file 偏移）：
  //   bundle  archon page-18311da465f33e85.js（start 316678371）
  //
  //   site 3 · tf normal   owner@316713062 / in-file 34690
  //     唯一带 data-shortcut-session-target 的一行（@316713585）；
  //     eo 的判选在 @316704521 / in-file 26150（不是 316704647）；
  //     悬停条 @316712166 / in-file 33795
  //       class="absolute right-1 top-1/2 -translate-y-1/2 z-[1]"
  //     条内原本只有 eo（cron 计划任务会话 td span 或 IM 会话 tu span）、
  //     !M&&!ed&&ev（6px 未读点 span）、tw（hidden group-hover:block 里的
  //     B.L/menu button，带 data-pinned-no-drag 与 data-sidebar-keep-open）。
  //     标题 @316713466 / in-file 35095，reserve 为三选一 + hover 变体。
  //
  //   site 5 · i$ pinned   owner@316823448
  //     group relative rounded-lg > main button.mavis-sidebar-item（h-8）
  //     > 唯一标题 div：min-w-0 flex-1 transition-all +
  //       q?'mr-[60px]':F?'mr-8 group-hover:mr-[60px] group-focus-within:mr-[60px]'
  //       :'mr-2 group-hover:mr-[60px] group-focus-within:mr-[60px]'
  //     【没有】data-shortcut-session-target。
  //     悬停条 @316825186：absolute right-0.5 top-1/2 -translate-y-1/2 z-[1]
  //     条内可选 badge span + actions div（q?'flex':'hidden group-hover:flex
  //     group-focus-within:flex' + ' h-[30px] items-center'）
  //     actions 里两个 button：unpin @316825648 与 B.L 包的 more @316826070，
  //     都是 type=button + data-pinned-no-drag，30x30。
  //     条本身【没有宽度】，靠内容撑到 60px。
  //
  //   site 6 · iK recent   owner@316838030（同 group / main button，但 h-[30px]）
  //     标题 reserve 同 site 5（ea?'mr-[60px]':ex? ... :'mr-2 ...'）
  //     悬停条 @316839699：absolute right-0.5 top-1/2 z-[1] flex w-[60px]
  //       -translate-y-1/2 justify-end  ← 定宽 60px
  //     actions div 多一个 justify-end；pin/unpin @316840272 在 !archived 时
  //     才存在，more 约 @316841000 由 B.L 包；两者同为 30x30。
  //
  // 明确【不支持】，不去改造：
  //   site 1 · project  915.a83017ebab649880.js@313469383（另一套行壳
  //             rounded-xl p-3 gap-6 + 自带 hover + 独立列表）
  //   site 2/4 · rename asar@316706896 / @316822001（行内是 input，没有悬停条）
  //   archived  只有 more、没有 pin/unpin 的那一种（上面的按钮数判据会拒绝）
  //
  // 硬规则：strip、mount 容器、标题三者都必须【唯一】命中。命中 0 个或 >1 个
  // 一律不挂按钮。"猜一个容器往里塞"正是这一节要防的事。
  var TOPLOCK_ATTR = 'data-mmx-toplock';
  var TOPLOCK_ID_ATTR = 'data-mmx-toplock-id';
  var TOPLOCK_KEY = 'mmxStatusTopLockV1';
  var TOPLOCK_VERSION = 1;
  // Order matters: irecent's token set is a strict SUPERSET of ipinned's, so it
  // has to be tried first or every recent row is claimed by the looser i$ shape
  // and the fixed-width strip never gets its rule.
  var TOPLOCK_SITES = [
    {
      name: 'irecent', px: 30, stripWidth: 60, titleBy: 'title-class',
      strip: ['absolute', 'right-0.5', 'top-1/2', 'z-[1]', 'flex', 'w-[60px]',
        '-translate-y-1/2', 'justify-end'],
      // The actions class is (ea?'flex':'hidden group-hover:flex
      // group-focus-within:flex') + ' h-[30px] items-center justify-end'. Only
      // the constant tokens are used: the hover tokens disappear entirely in
      // the always-visible branch, and keying on them would reject a normal row.
      mount: ['h-[30px]', 'items-center', 'justify-end'],
      // Fixed-width strip, and archived rows carry only "more" -- one native
      // button. Counting native buttons is structural and language independent.
      minNativeButtons: 2,
    },
    {
      name: 'ipinned', px: 30, stripWidth: 0, titleBy: 'title-class',
      strip: ['absolute', 'right-0.5', 'top-1/2', '-translate-y-1/2', 'z-[1]'],
      mount: ['h-[30px]', 'items-center'],
    },
    {
      // site 7 · mhd 置顶行. 600 行真机取证，形态处处不同：条是 right-1（不是
      // right-0.5），60px 那一格是【悬停才出现】的 group-hover:flex（不是
      // block），两个原生按钮是那一格的【兄弟】、住在条里。
      //
      // 这一条必须排在 tf-normal 之前，理由是结构而不是偏好：两者的条共享
      // 同样那五个 token，所以谁先命中谁说了算，而命中条之后是不回落的
      // fail-closed。mhd 行若先落到 tf-normal 那一条，它会在自己那条
      // group-hover:block 的 mount 上失败并整行拒掉——也就是报出来的症状。
      // 反过来，tf-normal 行的条不带下面这两个 token，这条查不到条，会
      // continue 到 tf-normal，两种行互不干扰。
      //
      // flex items-center 是取证时条上真实存在的 token，登记它们只是为了把
      // 这一条和 tf-normal 分开；少了它们，两条会抢同一组行。
      // px 36 而不是 30：宿主给的那一格是 w-[60px]，36 装得下，30 只是把一格
      // 填了一半，隔着 24px 空白看着像"小了一号"。
      // 宽度装得下，【高度装不下】：那一格是 h-[30px]，按钮是 36，于是它按
      // align-items:center 居中之后上下各溢出 3px。这是出厂事实，不是待修的
      // 缺陷——它之所以无害，是因为格、条、以及我们给格写的那条规则三处都没有
      // overflow-hidden：任何一处加上就会把图钉上下切掉，"按钮大一点"就变成
      // "图标缺一截"。34.6b 把这三处连同这个 3px 一起钉住，所以下一次改
      // 尺寸是一次有意识的决定，而不是一次顺手。
      // stripWidth 0（不是 60）：我们的按钮【住在那一格里】，不是条里第三个
      // 按钮。格本身已经算在条的内容里（60 + 两个 30 = 120），再给条写死
      // 60 + px 只会把宿主那两个 flex 兄弟压扁（它们默认可 shrink，我们的
      // 按钮 flex:none 不缩）——越大的按钮反而让整条右半边更小。条保持内容
      // 自适应，reserve 见 TOPLOCK_CELL_WIDTH。
      name: 'mhd-pinned', px: 36, stripWidth: 0, titleBy: 'title-class',
      strip: ['absolute', 'right-1', 'top-1/2', '-translate-y-1/2', 'z-[1]',
        'flex', 'items-center'],
      mount: ['h-[30px]', 'w-[60px]', 'items-center', 'group-hover:flex',
        'group-focus-within:flex'],
      // NO minNativeButtons on purpose: the host's own two buttons are the
      // mount's siblings inside the strip, so counting them under the mount is
      // a permanent 0 and the row could never match.
    },
    {
      name: 'tf-normal', px: 32, stripWidth: 0, titleBy: 'anchor',
      strip: ['absolute', 'right-1', 'top-1/2', '-translate-y-1/2', 'z-[1]'],
      mount: ['group-hover:block', 'group-focus-within:block'],
    },
  ];
  var TOPLOCK_PROJECT_SHELL = ['rounded-xl', 'p-3', 'gap-6'];
  // 我们的按钮【住在宿主自己定尺寸的那一格】里的 site（按 site 名索引）。
  //
  // 两种落位，承重数字完全不同，绝不能共用一个公式：
  //   兄弟位（irecent / ipinned）：按钮和宿主自己的按钮并排，所以它【自己占
  //     一份宽度】——标题让出 宿主原值 + px，条从 stripWidth 涨到
  //     stripWidth + px。
  //   格里（mhd-pinned）：按钮进的是宿主预留的 w-[60px] 悬停格，格已经算在
  //     条的内容里，宿主标题也已经为它留了 60px。这时候再加一次 px 就是把
  //     标题按【不存在的第二个按钮】再缩一次。所以这里 reserve 取 max(宿主
  //     原值, 格宽) = 格宽本身，条一条 width 规则都不写。
  //
  // 键是 site 名（site 表里没有这个字段，是刻意的：layout key 的算法是既有
  // 契约，不能动），值是宿主那一格的宽度；site 表里 px 必须 <= 这个值。
  var TOPLOCK_CELL_WIDTH = { 'mhd-pinned': 60 };
  // 图标跟着按钮走，按钮多大图标就多大：30px 按钮配 16px 图标（0.53），
  // 36px 就配 20px（0.55）。SVG 有 viewBox，放大不糊。
  var TOPLOCK_GLYPH_RATIO = 0.55;
  var TOPLOCK_TITLE_MARGIN = {
    'mr-2': 8, 'mr-8': 32, 'mr-10': 40, 'mr-[60px]': 60,
  };
  var TOPLOCK_TITLE_HOVER = {
    'group-hover:mr-[60px]': 60, 'group-focus-within:mr-[60px]': 60,
    'group-hover:mr-8': 32, 'group-focus-within:mr-8': 32,
  };
  var TOPLOCK_TITLE_SHAPE = ['min-w-0', 'flex-1', 'transition-all'];
  var TOPLOCK_RESERVE_ATTR = 'data-mmx-toplock-reserve';
  var TOPLOCK_MOUNT_ATTR = 'data-mmx-toplock-mount';
  var TOPLOCK_STRIP_ATTR = 'data-mmx-toplock-strip';
  var TOPLOCK_STYLE_ATTR = 'data-mmx-toplock-style';
  // 后台维持是【有界】的，而且有界不只是一帧一次。每一次真正写宿主都从这
  // 3 次预算里扣一次；扣光就 phase=paused / reason=budget-exhausted，并且
  // 在真人重新点一次可信点击之前【不再自动写】。没有预算就意味着用户或宿主
  // 在跟我们反复抢同一个位置时可以无限对拉 —— 那正是 toast 风暴的成因。
  var TOPLOCK_MAX_MAINT = 3;
  // 宿主返回之后，给"确认"留一趟趟【只读】的窗口。React 的 setState -> 重渲染
  // 不是同步的，宿主实测可以在第 4 趟甚至更晚才把新 order 落到 fiber 上；先前
  // 的 2 趟窗口会把一次成功的提交判成失败，再也不重试，那是误杀。这些趟次
  // 只读不写，所以窗口放大不会变成风暴。
  var TOPLOCK_CONFIRM_TRIES = 12;
  // 可见标签【恒定不变】，pressed 态一律交给 aria-pressed。按 W3C ARIA APG
  // 的 toggle button 语义：aria-pressed 的 true/false 成立的前提就是标签在
  // 两种状态下读起来一样；标签跟着状态变，就不该再用 aria-pressed，两者混搭
  // 会让辅助技术读出"既切换又改名"的四不像。所以：
  //   可见标签     永远同一句；
  //   aria-pressed 表达"是不是已经锁到最顶"；
  //   title / aria-label 承载这一次的具体说明（再点解除 / 阻塞原因 / 暂停原因）。
  // 机器码只留在 api.topLock().reason 里。
  var TOPLOCK_TEXT = '锁顶到最顶';
  var TOPLOCK_REASON_TEXT = {
    'idle': '尚未锁顶任何会话',
    'no-handle-pin-session': '当前宿主版本不支持置顶排序',
    'ambiguous-handle-pin-session': '宿主置顶回调不唯一，已停用',
    'unproven-fiber-tree': '无法确认宿主当前渲染树，已停用',
    'no-fiber-root': '无法确认宿主当前渲染树，已停用',
    'readonly-session': '该会话只读，无法锁顶',
    'readonly-probe-threw': '只读判定失败，已停用',
    'cloud-not-provable': '云端会话暂不支持锁顶',
    'no-session-row': '未找到会话行',
    'cap-mismatch': '会话身份与解析结果不一致，已停用',
    'busy': '上一次操作还没结束',
    'untrusted-click': '只响应真实点击',
    'row-gone': '会话行已变化',
    'button-gone': '按钮已失效',
    'already-first': '该会话已在最顶，无需重复写入',
    'runtime-unavailable': '后台维持状态无法保存，已停用（解除后可重试）',
    'pending-call': '正在等待宿主完成',
    'host-threw': '调用宿主失败',
    'host-rejected': '宿主拒绝了这次置顶',
    'unconfirmed-return': '宿主已返回但无法证明生效，自动维持已停用',
    'confirmed': '已确认位于最顶',
    'locked': '已锁顶，等待后台确认',
    'storage-write-failed': '无法保存锁意图，未对宿主做任何写入',
    'store-init-failed': '无法读取锁意图存储，已停用',
    'corrupt-storage': '锁意图存储已损坏，已忽略',
    'target-not-found': '目标会话当前不在列表中，维持已暂停',
    'view-unstable': '当前视图无法给出可信顺序，维持已暂停',
    'order-missing-id': '可信顺序里没有目标，但该顺序不足以证明删除，维持已暂停',
    'budget-exhausted': '后台维持已用尽次数，请重新点击以锁顶',
    'released': '已解除锁顶',
    'anchor-unproven': '宿主行内位置尚未确认，未挂载按钮',
    'paused': '已暂停',
  };
  var topLockGeneration = 0;
  var topLockState = {
    phase: 'idle', reason: 'idle',
    intentId: '', intentSource: '',
    confirmedId: '', confirmedAtTop: false,
    injected: 0, clicks: 0, calls: 0, noops: 0, blocked: 0,
    releases: 0, cleared: 0, maintCalls: 0, maintBudget: TOPLOCK_MAX_MAINT, maintBlocked: 0,
    // The order array identity the in-flight call was issued against. A resolve
    // is not a commit: confirmation additionally requires a DIFFERENT array,
    // because the host replaces the array on a real commit and reuses the one we
    // read while the update is still in flight.
    pendingOrderRef: null, pendingOrderOwner: '',
    // 接缝计数：能唯一识别 strip 与 title 的行数，和因此拒绝挂按钮的行数。
    // 一行"按钮没出现"必须能被这两者之一解释。
    anchorOk: 0, anchorRefused: 0,
    storageWrites: 0, storageFailures: 0, corrupt: 0,
    generation: 0, busy: false, passes: 0, confirmTries: 0,
    // 存储在首次解析时就读不到（例如隐私模式 / 配额禁用）。这不是一个可以
    // 每趟 apply 重写一遍的瞬时理由：它是这台浏览器上持久的事实，记下来，
    // 在【第一次成功的写入】之前保持不变，免得被 idle 之类覆盖掉。
    storageBroken: false,
    // A WRITE that failed is a different failure from a READ that failed, and
    // it has to survive the next pass: without this, topLockTick's idle branch
    // rewrote the reason to 'idle' one frame after the click and the user was
    // told nothing at all. Cleared only by a successful write.
    storageWriteFailed: false,
  };
  // 能力缓存：每个会话 id 只在第一次看见它时解析一次宿主 fiber 链，之后靠
  // 失效事件（一次点击、一次到最顶调用、dispose、每 N 趟）重算，而不是每帧对
  // 每一行都爬一遍 fiber。容量有上限，行为与 touched 的 64 条剪枝一致。
  var TOPLOCK_CAP_CACHE_MAX = 64;
  var TOPLOCK_CAP_PASSES = 30;
  var topLockCaps = new Map();

  function topLockReasonText(reason) {
    var r = String(reason || '');
    if (TOPLOCK_REASON_TEXT[r]) return TOPLOCK_REASON_TEXT[r];
    if (r.indexOf('source-not-local:') === 0) return '非本地视图，暂不支持锁顶';
    return '当前宿主版本不支持锁顶';
  }

  // Every failure funnels through here. The one thing it must always do is
  // clear the confirmed flag: a paused row whose button still renders solid red
  // is telling the user "it is at the top" when we have just admitted we cannot
  // prove that.
  function topLockPause(reason) {
    topLockState.confirmedAtTop = false;
    topLockState.confirmedId = '';
    topLockState.busy = false;
    topLockReason(reason, 'paused');
    return false;
  }

  // Budget and the "do not auto-retry this target" mark live on OUR window, so
  // a re-injection cannot hand the user a fresh allowance.
  //
  // BOUNDED BY CONSTRUCTION, not by housekeeping. r2 kept a blocked map keyed
  // by every id that had ever been paused: it grew without limit, and it was
  // never cleared, so a trusted release + re-lock still read the stale mark on
  // the next pass and the user could not get maintenance back. r3 keeps ONE
  // owner and ONE reason. "Paused for the current target" is the entire
  // meaning, and it survives re-injection because it lives on the window.
  //
  // A null runtime (an unpersistable window slot) means every one of these is
  // a refusal, never a silent private fallback. A throwaway budget would be
  // refilled from scratch on every re-injection, which is the exact lie this
  // runtime exists to prevent.
  function topLockBudgetReset(id) {
    var r = topLockRuntime();
    if (!r) return false;
    if (r.owner !== id) { r.owner = id; r.budget = TOPLOCK_MAX_MAINT; r.reason = ''; }
    return true;
  }
  function topLockBlockRetry(id, reason) {
    var r = topLockRuntime();
    if (!r) return false;
    r.owner = id;
    r.reason = String(reason || '');
    return true;
  }
  // Only the CURRENT owner's mark counts. A mark left behind by a different id
  // is not a reason to pause this one -- that was the "pause forever" bug.
  function topLockRetryBlocked(id) {
    var r = topLockRuntime();
    if (!r) return null;
    if (r.owner !== id) return null;
    return r.reason || null;
  }
  function topLockSpendBudget() {
    var r = topLockRuntime();
    if (!r) return 0;
    if (r.owner !== topLockState.intentId) { r.owner = topLockState.intentId; r.budget = TOPLOCK_MAX_MAINT; r.reason = ''; }
    if (r.budget > 0) r.budget--;
    topLockState.maintBudget = r.budget;
    return r.budget;
  }

  function topLockReason(reason, phase) {
    topLockState.reason = String(reason || '');
    if (phase) topLockState.phase = String(phase || '');
    // ONE write point for the cross-entry view, so 「到最顶」 can never see a
    // stale intent: every place that moves the intent or the phase ends here.
    topmostLockView.id = topLockState.intentId;
    topmostLockView.phase = topLockState.phase;
  }

  // 会话 id 的形状校验。与 topmostCapability 里的云端判据保持同一条线：裸数字
  // 一律视为云端 id（实测 2026-10-02，447993841729699），本地 id 一律以 mvs_
  // 开头。这里不猜任何一种新形状：认不出就不是本地 id，锁就不成立。
  function topLockValidId(id) {
    if (typeof id !== 'string') return false;
    if (!id) return false;
    if (/^[0-9]+$/.test(id)) return false;
    return /^mvs_[A-Za-z0-9]+$/.test(id);
  }

  // ---- 存储：只写 {version, source, id}，没有排序表、没有标题、没有正文 ----
  function topLockStoreSet(id) {
    var payload = { version: TOPLOCK_VERSION, source: 'local', id: id };
    try {
      window.localStorage.setItem(TOPLOCK_KEY, JSON.stringify(payload));
      topLockState.storageWrites++;
      topLockState.storageBroken = false;
      // r4: a SUCCESSFUL storage operation is what clears the write-failure
      // latch, and there are exactly TWO such places: this one (setItem
      // succeeded) and topLockStoreClear below (removeItem succeeded). r3
      // cleared storageBroken here but not storageWriteFailed, so once a write
      // had failed the tick kept pausing with 'storage-write-failed' forever --
      // including after the user clicked again and the click DID land in
      // storage. That made a recovered browser look permanently broken and
      // stopped the host from ever being pushed down again.
      //
      // What is NOT allowed to clear it: load(), any repaint, any pass of
      // topLockTick, and the two failure branches. The latch is therefore
      // cleared on success and set on failure, and by nothing else.
      topLockState.storageWriteFailed = false;
      return true;
    } catch (e) {
      topLockState.storageFailures++;
      topLockState.storageWriteFailed = true;
      return false;
    }
  }
  function topLockStoreClear() {
    try {
      window.localStorage.removeItem(TOPLOCK_KEY);
      topLockState.storageWrites++;
      topLockState.storageBroken = false;
      topLockState.storageWriteFailed = false;
      return true;
    } catch (e) {
      topLockState.storageFailures++;
      topLockState.storageWriteFailed = true;
      return false;
    }
  }
  // 只读一次解析。存储坏掉时【不猜】：坏掉的意图被忽略并计数，绝不退化成
  // "锁住上一行"或者"把任意一行当锁顶目标"。
  function topLockLoad() {
    var raw;
    try {
      raw = window.localStorage.getItem(TOPLOCK_KEY);
    } catch (e) {
      topLockState.storageBroken = true;
      topLockReason('store-init-failed', 'paused');
      return false;
    }
    if (raw === null || raw === undefined) {
      topLockReason('idle', 'idle');
      return true;
    }
    var parsed = null;
    try { parsed = JSON.parse(String(raw)); } catch (e) { parsed = null; }
    if (!parsed || typeof parsed !== 'object' || isArray(parsed)) {
      topLockState.corrupt++;
      topLockReason('corrupt-storage', 'idle');
      return true;
    }
    if (parsed.version !== TOPLOCK_VERSION
      || parsed.source !== 'local'
      || !topLockValidId(parsed.id)) {
      topLockState.corrupt++;
      topLockReason('corrupt-storage', 'idle');
      return true;
    }
    // 首次载入：【只记下意图】。不自动挪位置、不复活会话、不凭空造行。
    // 位置要等后面拿到可信 order 再说。
    topLockState.intentId = parsed.id;
    topLockState.intentSource = 'local';
    // Adopt whatever the PREVIOUS instance left behind. A fresh load must not
    // reset the budget or forget that this target already failed: doing that on
    // every daemon refresh is exactly the "unlimited automatic retry" the
    // promise forbids.
    var rt = topLockRuntime();
    if (!rt) {
      // No persistable runtime: we can still SHOW the intent, but we must not
      // background-maintain it -- a throwaway budget would be handed back in
      // full on every re-injection, which is the promise this runtime exists to
      // keep.
      topLockGeneration++;
      topLockState.generation = topLockGeneration;
      topLockState.maintBudget = 0;
      topLockReason('runtime-unavailable', 'paused');
      return true;
    }
    // ADOPT, never re-arm. A load is not a user gesture, so it must not refill
    // the budget or clear the no-retry mark -- that is what made r2 hand the
    // user three fresh attempts on every daemon refresh.
    if (rt.owner !== parsed.id) { rt.owner = parsed.id; rt.budget = TOPLOCK_MAX_MAINT; }
    topLockState.maintBudget = rt.budget;
    topLockGeneration++;
    topLockState.generation = topLockGeneration;
    var blocked = rt.owner === parsed.id ? (rt.reason || null) : null;
    if (blocked) topLockPause(blocked);
    else topLockReason('locked', 'locked');
    return true;
  }

  function topLockHasAll(className, tokens) {
    var list = String(className || '').split(/\s+/);
    for (var i = 0; i < tokens.length; i++) if (list.indexOf(tokens[i]) < 0) return false;
    return true;
  }

  // Unique hit of one shape. 0 or more than 1 both return null: that is the
  // fail-closed rule, not a stylistic choice.
  function topLockUniqueByShape(scope, tokens, tag) {
    if (!scope || !scope.querySelectorAll) return null;
    var nodes = scope.querySelectorAll(tag || 'div');
    var found = null;
    for (var i = 0; i < nodes.length; i++) {
      if (!topLockHasAll(nodes[i].getAttribute('class'), tokens)) continue;
      if (found) return null;
      found = nodes[i];
    }
    return found;
  }

  // Every element we are about to write into must belong to THIS row. A strip,
  // a mount or a title that resolves to a different session is somebody else's.
  function topLockOwnedBy(el, rowEl) {
    if (!el || !el.closest) return false;
    var owner = el.closest('[data-session-id]');
    return !!owner && owner === rowEl;
  }

  // Native buttons that really belong to this row and are not ours. Counting
  // "every button under the mount" would count our own, and would count another
  // row's buttons when a row is nested (the project shell nests rows).
  function topLockNativeButtons(mount, rowEl) {
    var all = mount.querySelectorAll('button');
    var n = 0;
    for (var i = 0; i < all.length; i++) {
      if (all[i].getAttribute(TOPLOCK_ATTR)) continue;
      if (!topLockOwnedBy(all[i], rowEl)) continue;
      n++;
    }
    return n;
  }

  // The title, and the reserve it already carries.
  //
  // Two corrections over the previous version:
  //  1. For the tf-normal site the data-shortcut-session-target element is the
  //     row's MAIN BUTTON; the mr-* tokens live on the title div INSIDE it.
  //     Measuring the button itself was measuring the wrong element.
  //  2. Exactly one resting margin token and at most one hover / one focus
  //     token. "Last one wins" is how a row whose margin we cannot read ends up
  //     silently carrying somebody else's reserve.
  function topLockReserveOf(rowEl, site) {
    var scope = rowEl;
    var host = null;
    if (site.titleBy === 'anchor') {
      host = rowEl.querySelector('[data-shortcut-session-target]');
      if (!host || !topLockOwnedBy(host, rowEl)) return null;
      scope = host;
    }
    var titleEl = topLockUniqueByShape(scope, TOPLOCK_TITLE_SHAPE, 'div');
    if (!titleEl || !topLockOwnedBy(titleEl, rowEl)) return null;
    var list = String(titleEl.getAttribute('class') || '').split(/\s+/);
    var rest = null;
    var hover = null;
    var focus = null;
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (TOPLOCK_TITLE_MARGIN[t] !== undefined) {
        if (rest !== null) return null;               // two candidates -> refuse
        rest = TOPLOCK_TITLE_MARGIN[t];
        continue;
      }
      if (TOPLOCK_TITLE_HOVER[t] === undefined) continue;
      if (t.indexOf('focus-within') >= 0) {
        if (focus !== null) return null;
        focus = TOPLOCK_TITLE_HOVER[t];
      } else {
        if (hover !== null) return null;
        hover = TOPLOCK_TITLE_HOVER[t];
      }
    }
    if (rest === null) return null;
    return { titleEl: titleEl, rest: rest, hover: hover, focus: focus };
  }

  // Strip / mount / title, resolved once, all proved to belong to this row.
  function topLockResolveRow(rowEl) {
    if (!rowEl || !rowEl.querySelectorAll) return null;
    if (topLockHasAll(rowEl.getAttribute('class'), TOPLOCK_PROJECT_SHELL)) return null;
    var parent = rowEl.parentElement;
    if (parent && topLockHasAll(parent.getAttribute('class'), TOPLOCK_PROJECT_SHELL)) return null;
    for (var si = 0; si < TOPLOCK_SITES.length; si++) {
      var site = TOPLOCK_SITES[si];
      var strip = topLockUniqueByShape(rowEl, site.strip, 'div');
      if (!strip) continue;
      if (!topLockOwnedBy(strip, rowEl)) return null;
      // The strip has now pinned down which row shell this is. From here on any
      // failure is a REFUSAL, never "try a looser shape next": irecent is a
      // superset of ipinned, so a fall-through would let an archived irecent row
      // be claimed by the ipinned shape, which does not count native buttons.
      var mount = topLockUniqueByShape(strip, site.mount, 'div');
      if (!mount || !topLockOwnedBy(mount, rowEl)) return null;
      var res = topLockReserveOf(rowEl, site);
      if (!res) return null;
      if (site.minNativeButtons
        && topLockNativeButtons(mount, rowEl) < site.minNativeButtons) return null;
      // Is our own button going to be laid out in a row? tf-normal's mount is
      // display:block, so a bare sibling would stack UNDER the host's own menu
      // button instead of sitting beside it.
      var alwaysVisible = !topLockHasAll(mount.getAttribute('class'),
        ['group-hover:flex']) && !topLockHasAll(mount.getAttribute('class'),
        ['group-hover:block']);
      return {
        site: site, strip: strip, mount: mount,
        title: res.titleEl, rest: res.rest, hover: res.hover, focus: res.focus,
        alwaysVisible: alwaysVisible,
      };
    }
    return null;
  }

  // ---- our own stylesheet -------------------------------------------------
  //
  // One node, rebuilt from a registry that lives on OUR window, and written
  // only when the text actually changes. The previous version appended a rule
  // per row per apply pass with a GENERIC selector, which was wrong twice over:
  // the sheet grew without bound, and because every row matched the same
  // selector with equal specificity, the last row's margin silently won for all
  // of them.
  //
  // Now every rule is keyed by the exact layout it was computed for, carried in
  // the marker's own VALUE, so two rows with different reserves cannot collide
  // and two rows with the same reserve share one rule.
  var TOPLOCK_BASE_CSS =
    '.mmx-toplock-btn{appearance:none;-webkit-appearance:none;display:inline-flex;'
    + 'align-items:center;justify-content:center;box-sizing:border-box;flex:none;'
    + 'background:transparent;border:0;padding:0;margin:0;cursor:pointer;'
    + 'pointer-events:auto;color:var(--red_400,#ef4449)!important}'
    + '.mmx-toplock-btn.is-blocked{color:var(--gray_400,#9ca3af)!important;cursor:not-allowed}'
    + '.mmx-toplock-btn:focus-visible{outline:2px solid var(--red_400,#ef4449);outline-offset:1px}'
    + '.mmx-toplock-glyph{width:16px;height:16px;display:block;pointer-events:none;'
    + 'flex:none;color:inherit}'
    + '.mmx-toplock-glyph path{fill:none;stroke:currentColor;stroke-width:1.5;'
    + 'stroke-linecap:round;stroke-linejoin:round}'
    + '.mmx-toplock-glyph.is-solid path{fill:currentColor;stroke:none}';

  function topLockStyleNode() {
    var style = document.querySelector('[' + TOPLOCK_STYLE_ATTR + ']');
    if (style) return style;
    style = document.createElement('style');
    style.setAttribute(TOPLOCK_STYLE_ATTR, '1');
    var head = document.head || document.body;
    if (!head) return null;
    head.appendChild(style);
    return style;
  }

  // Emit the layout rules for ONE key, once, ever. Returns the key so the
  // caller can stamp it onto the title / strip / mount.
  function topLockEnsureLayoutKey(place) {
    var key = 'm' + place.rest
      + 'h' + (place.hover === null || place.hover === undefined ? 'x' : place.hover)
      + 'f' + (place.focus === null || place.focus === undefined ? 'x' : place.focus)
      + 'p' + place.site.px
      + 'a' + (place.alwaysVisible ? 1 : 0)
      + 'w' + place.site.stripWidth;
    var r = topLockCssRegistry();
    if (!r.rules[key]) {
      var q = '[' + TOPLOCK_RESERVE_ATTR + '="' + key + '"]';
      var sq = '[' + TOPLOCK_STRIP_ATTR + '="' + key + '"]';
      var mq = '[' + TOPLOCK_MOUNT_ATTR + '="' + key + '"]';
      var rule = TOPLOCK_BASE_CSS;
      var px = place.site.px;
      // 0 = 我们的按钮是宿主按钮的【兄弟】，自己占一份宽度；非 0 = 它住在
      // 宿主定尺寸的那一格里，格已经算在条里、也已经被标题预留了。
      var cell = TOPLOCK_CELL_WIDTH[place.site.name] || 0;
      // 标题该让出多少：兄弟位是 宿主原值 + px；格里是 max(宿主原值, 格宽)
      // ——格宽就是宿主自己为这一格留的量，绝不能比它少，也绝不能再多加一个
      // px（那一格里并没有第二个按钮）。
      var need = function (hostValue) {
        return cell ? Math.max(hostValue, cell) : hostValue + px;
      };
      // AT REST the host's own value stands: our button is inside a container
      // that is display:none until hover, so it occupies no room and must not
      // shrink the title for nothing. Only the always-visible actions branch
      // needs room at rest.
      if (place.alwaysVisible) {
        rule += q + '{margin-right:' + need(place.rest) + 'px}';
        if (place.site.stripWidth && !cell) {
          rule += sq + '{width:' + (place.site.stripWidth + px) + 'px}';
        }
      }
      if (place.hover !== null && place.hover !== undefined) {
        rule += '.group:hover ' + q + '{margin-right:' + need(place.hover) + 'px}';
      }
      if (place.focus !== null && place.focus !== undefined) {
        rule += '.group:focus-within ' + q + '{margin-right:' + need(place.focus) + 'px}';
      }
      if (!place.alwaysVisible && place.site.stripWidth && !cell) {
        rule += '.group:hover ' + sq + '{width:' + (place.site.stripWidth + px) + 'px}';
        rule += '.group:focus-within ' + sq + '{width:' + (place.site.stripWidth + px) + 'px}';
      }
      // tf-normal's mount is display:block; our sibling would stack under the
      // host's own menu button. Laying the mount out as a row is a layout-only
      // change on OUR marked element and leaves both buttons intact.
      //
      // 格里位（mhd）多两件事，都只写在我们自己那一条规则上，宿主的 class 一
      // 个字都不动：按钮在格子里【居中】（贴着格子左边会和右侧的 12px 空白
      // 看着没对齐，而格宽正是标题让出的宽度，居中才配得上那个数），以及图
      // 标跟着按钮放大（按钮从 30 到 36，图标还停在 16 就像"同一个图标换了个
      // 稍大的盒子"）。选择器是 mount 的后代，按钮就在 mount 里。
      rule += mq + '{display:flex;align-items:center'
        + (cell ? ';justify-content:center' : '') + '}';
      if (cell) {
        var gpx = Math.round(px * TOPLOCK_GLYPH_RATIO);
        rule += mq + ' .mmx-toplock-glyph{width:' + gpx + 'px;height:' + gpx + 'px}';
      }
      r.rules[key] = rule;
      topLockWriteCss();
    }
    return key;
  }

  function topLockWriteCss() {
    var style = topLockStyleNode();
    if (!style) return;
    var text = '';
    var r = topLockCssRegistry();
    for (var k in r.rules) {
      if (!Object.prototype.hasOwnProperty.call(r.rules, k)) continue;
      text += r.rules[k];
    }
    // The whole point: no write unless the text really is different.
    if (String(style.textContent || '') === text) return;
    style.textContent = text;
  }

  function topLockSetAttr(el, name, value) {
    if (!el) return false;
    var cur = el.getAttribute(name);
    if (cur === value) return false;
    el.setAttribute(name, value);
    return true;
  }

  // Stamp / refresh our own marks. The host's class and inline style are never
  // written, and a mark is only re-stamped when its key actually changed --
  // that is what keeps a runtime class change visible without rewriting the
  // stylesheet on every pass.
  function topLockApplyReserve(place) {
    var key = topLockEnsureLayoutKey(place);
    var wrote = false;
    wrote = topLockSetAttr(place.title, TOPLOCK_RESERVE_ATTR, key) || wrote;
    wrote = topLockSetAttr(place.mount, TOPLOCK_MOUNT_ATTR, key) || wrote;
    if (place.site.stripWidth) {
      wrote = topLockSetAttr(place.strip, TOPLOCK_STRIP_ATTR, key) || wrote;
    }
    topLockWriteCss();
    return wrote;
  }

  // Take every trace of ours out of ONE row. Scoped to that row on purpose: a
  // row going unknown must not strip its neighbour.
  function topLockStripRow(rowEl) {
    if (!rowEl || !rowEl.querySelectorAll) return 0;
    var n = 0;
    var btns = rowEl.querySelectorAll('[' + TOPLOCK_ATTR + ']');
    for (var i = 0; i < btns.length; i++) { try { btns[i].remove(); n++; } catch (e) {} }
    var res = rowEl.querySelectorAll('[' + TOPLOCK_RESERVE_ATTR + ']');
    for (var r = 0; r < res.length; r++) { try { res[r].removeAttribute(TOPLOCK_RESERVE_ATTR); } catch (e) {} }
    var str = rowEl.querySelectorAll('[' + TOPLOCK_STRIP_ATTR + ']');
    for (var w = 0; w < str.length; w++) { try { str[w].removeAttribute(TOPLOCK_STRIP_ATTR); } catch (e) {} }
    var mnt = rowEl.querySelectorAll('[' + TOPLOCK_MOUNT_ATTR + ']');
    for (var m = 0; m < mnt.length; m++) { try { mnt[m].removeAttribute(TOPLOCK_MOUNT_ATTR); } catch (e) {} }
    return n;
  }

  // ---- 能力缓存（懒解析 + 失效，不做每帧全量爬 fiber） ----
  function topLockInvalidateCaps() { topLockCaps.clear(); }
  function topLockCapOf(rowEl, id) {
    var hit = topLockCaps.get(id);
    if (hit && topLockState.passes - hit.at < TOPLOCK_CAP_PASSES) return hit;
    var cap = topmostCapability(rowEl);
    var rec = {
      available: cap.available === true, reason: cap.reason || '',
      at: topLockState.passes, orderLength: -1, hasOrder: false,
    };
    if (rec.available && cap.order && isArray(cap.order)) {
      rec.orderLength = cap.order.length;
      rec.hasOrder = true;
    }
    topLockCaps.set(id, rec);
    if (topLockCaps.size > TOPLOCK_CAP_CACHE_MAX) {
      var drop = [];
      topLockCaps.forEach(function (v, k) { drop.push(k); });
      for (var d = 0; d < drop.length - TOPLOCK_CAP_CACHE_MAX; d++) topLockCaps.delete(drop[d]);
    }
    return rec;
  }

  // ---- 按钮规格：轮廓红 / 实心红 / 文案 / 无障碍，全部从同一处派生 ----
  //
  // 未锁 = 轮廓红且 aria-pressed=false；只有真正被【新鲜的宿主 order】确认在
  // 首位的那一个才是实心红。pending / paused / 能力不足各有自己的中文文案，
  // 互不混用，绝不把机器码写进界面。
  //
  // 关于"禁用"：这里【不使用原生 disabled 属性】，也不用 aria-disabled 之外
  // 的任何拦截。原因有二，都是硬的：
  //   1. 原生 disabled 的按钮"不能被按下也不能被聚焦"（MDN button 参考），
  //      一旦用它，当前锁的解除入口会在能力中途失效时【连 Tab 都到不了】。
  //   2. aria-pressed 才描述"按下态"，aria-disabled 只描述"禁用态"；两者分开
  //      写，屏幕阅读器才不会把"已锁顶"读成"不可用"。
  // 真正的拦截在 click 处理里做，所以能力不足的按钮仍可被聚焦、可读出原因、
  // 并且在【它就是当前锁目标】时依然是唯一的解除入口。
  function topLockButtonSpec(id, capRec, phase, reason) {
    var isTarget = !!topLockState.intentId && id === topLockState.intentId;
    var pressed = isTarget && topLockState.confirmedAtTop
      && topLockState.confirmedId === id;
    var blocked = !capRec.available && !isTarget;
    var desc, ariaDisabled = null;
    if (pressed) {
      desc = '已在最顶（再点一次解除）';
    } else if (isTarget && (phase === 'paused' || phase === 'awaiting')) {
      // 一个手势一个含义：点当前目标【永远】是解除，哪怕它正暂停着。暂停后的
      // 重试路径因此是"解除 -> 再点一次锁顶"，两步各自清楚，不猜。
      desc = '维持已暂停：' + topLockReasonText(reason) + '（点按解除）';
    } else if (isTarget && phase === 'pending') {
      desc = topLockReasonText('pending-call');
    } else if (blocked) {
      desc = '当前不可用：' + topLockReasonText(capRec.reason);
      ariaDisabled = 'true';
    } else {
      desc = '把该会话置顶到置顶区最顶';
    }
    return {
      // The accessible name NEVER changes, whatever the state. Per the ARIA APG
      // toggle-button pattern, aria-pressed is only meaningful while the name
      // stays put; the state goes into the DESCRIPTION instead.
      ariaLabel: TOPLOCK_TEXT,
      title: desc,
      ariaDescription: desc,
      ariaDisabled: ariaDisabled,
      pressed: pressed, actionable: !blocked, isTarget: isTarget,
    };
  }

  // The glyph is real SVG built through the namespace API -- createElementNS plus
  // setAttribute on a <path>. No innerHTML anywhere in this module: one stray
  // interpolation would be both an injection surface and a parser mismatch
  // between us and the host.
  //
  // Outline when not locked, solid when the host's fresh order has actually
  // confirmed the row at index 0. Nothing else gets the solid form.
  var TOPLOCK_SVG_NS = 'http://www.w3.org/2000/svg';
  function topLockBuildGlyph() {
    var svg = document.createElementNS(TOPLOCK_SVG_NS, 'svg');
    svg.setAttribute('class', 'mmx-toplock-glyph');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    var path = document.createElementNS(TOPLOCK_SVG_NS, 'path');
    // An upward pin: a shaft with a head, and a bar underneath to sit on.
    path.setAttribute('d', 'M8 1.6l3 3.2h-2v4.1h2.6v1.5H4.4V8.9H7V4.8H5z');
    svg.appendChild(path);
    return svg;
  }

  function topLockBuildButton(id, spec, px) {
    var btn = document.createElement('button');
    // type=button：默认的 submit 在有 form owner 时会提交表单，这里显式钉死。
    btn.setAttribute('type', 'button');
    // 宿主自己的悬停按钮就带这两个属性（asar@316712166 内的 B.L button）：
    // data-pinned-no-drag 让拖拽排序跳过它，data-sidebar-keep-open 让点击
    // 不折叠侧栏。少任何一个，我们这个"第三方"按钮在宿主眼里就是个异常。
    btn.setAttribute('data-pinned-no-drag', 'true');
    btn.setAttribute('data-sidebar-keep-open', 'true');
    btn.setAttribute('data-mmx-toplock-px', String(px));
    btn.setAttribute(TOPLOCK_ATTR, '1');
    btn.setAttribute(TOPLOCK_ID_ATTR, id);
    // The glyph is appended ONCE and then never rebuilt. Rebuilding it every
    // pass would be a childList mutation inside the observed subtree, and the
    // observer would schedule another pass -- a loop that never converges.
    btn.__glyph = topLockBuildGlyph();
    btn.appendChild(btn.__glyph);
    btn.addEventListener('click', function (ev) { onTopLockActivate(ev, btn, id); });
    // pointerdown is where the host's drag gesture starts. Stopping it there
    // keeps a drag from swallowing the press. preventDefault is deliberately
    // NOT called: it would suppress the focus the button needs for keyboard use.
    btn.addEventListener('pointerdown', function (ev) {
      if (ev && ev.stopPropagation) { try { ev.stopPropagation(); } catch (e) {} }
    });
    return btn;
  }

  // Every write below is a no-op unless the value really changed. This is the
  // difference between "we repaint when something happens" and "we repaint
  // forever": the observer sees zero mutations on a steady-state pass.
  function topLockApplySpec(btn, spec) {
    if (!btn) return 0;
    var wrote = 0;
    // Tailwind arbitrary values need a UNIT: h-[30] is not a height, h-[30px] is.
    var px = btn.getAttribute('data-mmx-toplock-px') || '32';
    var cls = 'mmx-toplock-btn flex items-center justify-center h-[' + px + 'px] w-[' + px + 'px]'
      + (spec.pressed ? ' is-locked' : ' is-idle')
      + (spec.actionable ? '' : ' is-blocked');
    if (btn.className !== cls) { btn.className = cls; wrote++; }
    wrote += topLockSetAttr(btn, 'aria-label', spec.ariaLabel) ? 1 : 0;
    wrote += topLockSetAttr(btn, 'title', spec.title) ? 1 : 0;
    wrote += topLockSetAttr(btn, 'aria-description', spec.ariaDescription) ? 1 : 0;
    wrote += topLockSetAttr(btn, 'aria-pressed', spec.pressed ? 'true' : 'false') ? 1 : 0;
    if (spec.ariaDisabled) {
      wrote += topLockSetAttr(btn, 'aria-disabled', spec.ariaDisabled) ? 1 : 0;
    } else if (btn.getAttribute('aria-disabled') !== null) {
      btn.removeAttribute('aria-disabled'); wrote++;
    }
    var glyph = btn.__glyph;
    if (glyph) {
      var gcls = 'mmx-toplock-glyph' + (spec.pressed ? ' is-solid' : '');
      if (glyph.getAttribute('class') !== gcls) { glyph.setAttribute('class', gcls); wrote++; }
    }
    return wrote;
  }

  // 只读按钮的规范来源：锁意图 + 缓存的能力判定。不在这里爬 fiber，所以每趟
  // apply 扫过几百行也只是一次 Map 查表。
  function topLockSpecFor(id) {
    var capRec = topLockCaps.get(id);
    if (!capRec) capRec = { available: false, reason: 'no-session-row', at: -1 };
    return topLockButtonSpec(id, capRec, topLockState.phase, topLockState.reason);
  }

  // 每趟 apply 对每一行走一次。幂等：同一个 id 复用同一个节点并原地更新；
  // 虚拟化把节点换给别的会话时，旧按钮按自己记下的 id 被清掉而不是跟着走。
  function topLockRow(rowEl, id) {
    var place = topLockResolveRow(rowEl);
    if (!place) {
      // The row turned into something we have not proven (a rename input, the
      // project shell, an archived variant). Anything WE left in it goes now --
      // scoped to this row, so a neighbour keeps its own button and reserve.
      topLockStripRow(rowEl);
      topLockState.anchorRefused++;
      return;
    }
    var anchor = place.mount;
    topLockApplyReserve(place);
    topLockState.anchorOk++;
    // 首次看见这个 id 时解析一次宿主能力，之后靠缓存。每一行每次 apply 都调用
    // 这里，但只有缓存未命中时才真的爬 fiber。
    topLockCapOf(rowEl, id);
    var existing = anchor.querySelector('[' + TOPLOCK_ATTR + ']');
    if (existing && existing.getAttribute(TOPLOCK_ID_ATTR) !== id) {
      try { existing.remove(); } catch (e) {}
      existing = null;
    }
    var spec = topLockSpecFor(id);
    if (existing) { topLockApplySpec(existing, spec); topLockState.injected++; return; }
    var btn = topLockBuildButton(id, spec, place.site.px);
    topLockApplySpec(btn, spec);
    anchor.appendChild(btn);          // 只加不换
    topLockState.injected++;
  }

  // 清掉挂在已消失行 / 已改主语行上的按钮。虚拟化下这是常态，不是异常。
  // topLockState.injected 是纯派生计数：节点一被摘掉，下一趟就重算；dispose()
  // 之后整个实例连同 api 一起消失，所以那里要保证的是"节点一个不剩"，而不是
  // 把这个计数清零（INV-11 要求的是前者）。
  function topLockPrune() {
    var nodes = document.querySelectorAll('[' + TOPLOCK_ATTR + ']');
    var live = 0;
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var row = n.closest ? n.closest('[data-session-id]') : null;
      var ok = row && row.isConnected
        && row.getAttribute('data-session-id') === n.getAttribute(TOPLOCK_ID_ATTR);
      if (ok) { live++; continue; }
      try { n.remove(); } catch (e) {}
    }
    topLockState.injected = live;
    // 虚拟化把行抽走之后，它头上那颗 reserve 标记也必须跟着摘，否则一个已经
    // 不存在的行会永远占着标题的右边距。
    var marks = document.querySelectorAll('[' + TOPLOCK_RESERVE_ATTR + ']');
    for (var m = 0; m < marks.length; m++) {
      var holder = marks[m].closest ? marks[m].closest('[data-session-id]') : null;
      if (holder && holder.isConnected) continue;
      try { marks[m].removeAttribute(TOPLOCK_RESERVE_ATTR); } catch (e) {}
    }
    var strips = document.querySelectorAll('[' + TOPLOCK_STRIP_ATTR + ']');
    for (var w = 0; w < strips.length; w++) {
      var sHolder = strips[w].closest ? strips[w].closest('[data-session-id]') : null;
      if (sHolder && sHolder.isConnected) continue;
      try { strips[w].removeAttribute(TOPLOCK_STRIP_ATTR); } catch (e) {}
    }
    var mounts = document.querySelectorAll('[' + TOPLOCK_MOUNT_ATTR + ']');
    for (var mo = 0; mo < mounts.length; mo++) {
      var mHolder = mounts[mo].closest ? mounts[mo].closest('[data-session-id]') : null;
      if (mHolder && mHolder.isConnected) continue;
      try { mounts[mo].removeAttribute(TOPLOCK_MOUNT_ATTR); } catch (e) {}
    }
  }

  // 找到锁意图对应的那一行，并且证明它就是那一行。
  function topLockIntentRow() {
    var id = topLockState.intentId;
    if (!id) return null;
    var row = null;
    try { row = document.querySelector('[data-session-id="' + id + '"]'); } catch (e) { row = null; }
    if (!row) return null;
    if (!row.isConnected) return null;
    if (row.getAttribute('data-session-id') !== id) return null;
    return row;
  }

  // 从宿主自己那份 order 里读"现在谁在最顶"。只有 topmostCapability 在
  // fiber 树、hook 形状、source 与只读探针【全部证明通过】之后才会带上
  // order，所以拿到它就等于拿到了宿主当前渲染树的证明。
  function topLockHostView(rowEl) {
    var cap = topmostCapability(rowEl);
    if (!cap.available || !cap.order || !isArray(cap.order)) return null;
    // probe is the host OWN isReadOnlySessionById, taken from the same
    // unique seven-dep hook the capability gate just proved. Handing it out is
    // not a new host API and it does not relax "current and unique": the
    // witness path below calls it with the TARGET id, which is the whole point
    // (see topLockTrustedWitness).
    return { id: cap.id, source: cap.source, order: cap.order, fn: cap.fn, probe: cap.probe };
  }

  // 可信地判定"目标在宿主 order 里还在不在"。
  //   order 拿不到          -> view-unstable（视图切换/过滤/虚拟化），不清锁
  //   order 为空            -> order-missing-id，空数组证明不了任何删除，不清锁
  //   order 非空且不含目标  -> 这是正面证据：宿主自己加载好的列表里没有它
  //   order 非空且含目标    -> 目标还在，继续维持
  // 绝不用"连续两趟都没看见"来推断删除：那是猜，不是证据。
  // 'present'  the target ref is in the host's own current order.
  // 'empty'    a proven order that carries no refs at all.
  // 'absent'   a non-empty proven order that does not list the target.
  // 'unknown'  no proven order could be obtained at all.
  //
  // 'absent' is NOT proof that the host finished loading and NOT proof that the
  // session was unpinned -- a mid-load snapshot looks identical. So it never
  // clears a lock and never triggers a background write; see topLockTick.
  function topLockPresence(view) {
    if (!view || !view.order) return 'unknown';
    if (!view.order.length) return 'empty';
    for (var i = 0; i < view.order.length; i++) {
      var it = view.order[i];
      if (it && it.type === 'session' && String(it.id) === topLockState.intentId) return 'present';
    }
    return 'absent';
  }

  // Confirmation needs THREE independent things, not one:
  //   1. the row really is at index 0 in a PROVEN local order;
  //   2. the order is not the very array the in-flight call was issued against
  //      -- the host replaces the array on a real commit, so a same-identity
  //      array coming back means we are still staring at the pre-update
  //      snapshot;
  //   3. no unconfirmed call is outstanding for this target.
  // A resolve on its own proves nothing, which is the whole reason this
  // function exists.
  // The best proven view we can get, whether or not the intent row is on
  // screen. "Proven" means it came out of topmostCapability, so the fiber tree,
  // the unique seven-dep hook, the local source and the read-only probe have all
  // already been established.
  // The target's row is not on screen (virtualised, filtered, or a different
  // view). We may still read a trusted order and the trusted hook FROM ANOTHER
  // connected local row -- but that row is NOT the target, so its own
  // capability says nothing about whether the TARGET can be written.
  //
  // r2 borrowed the witness's writability wholesale: it probed
  // isReadOnlySessionById(witnessId) and then wrote intentId. A read-only
  // target therefore inherited a writable witness's verdict. r3 asks the host
  // about the TARGET id, through the SAME single proven hook, and refuses the
  // whole path if the answer is read-only or cannot be obtained.
  function topLockTrustedWitness() {
    var sec = document.querySelector('[data-pinned-section]');
    var row = (sec && sec.querySelector('[data-session-id]'))
      || document.querySelector('[data-session-id]');
    if (!row) return null;
    var view = topLockHostView(row);
    if (!view) return null;
    // The intent row itself: the capability already answered for this id.
    if (view.id === topLockState.intentId) return view;
    if (typeof view.probe !== 'function') {
      view.targetReason = 'view-unstable';
      return view;
    }
    var writable;
    try {
      writable = !view.probe(topLockState.intentId, view.source);
    } catch (e) {
      writable = false;
      view.targetReason = 'readonly-probe-threw';
      return view;
    }
    if (!writable) { view.targetReason = 'readonly-session'; return view; }
    return view;
  }

  // ONE reason for every unproven presence case. The point of collapsing them is
  // that none of them may be read as a claim that the host had finished loading:
  // an empty order and a non-empty order that merely lacks the ref are the same
  // situation as far as we are concerned, because we cannot tell a mid-load
  // snapshot from a finished one.
  function topLockPauseReasonFor(presence) {
    return presence === 'unknown' ? 'view-unstable' : 'order-missing-id';
  }

  function topLockConfirm(view) {
    if (topLockState.pendingOrderOwner === topLockState.intentId
      && topLockState.pendingOrderRef
      && view && view.order === topLockState.pendingOrderRef) {
      topLockState.confirmedAtTop = false;
      topLockState.confirmedId = '';
      return false;
    }
    var first = view && view.order && view.order.length ? view.order[0] : null;
    var atTop = !!(first && first.type === 'session'
      && String(first.id) === topLockState.intentId
      && view.source === 'local');
    if (atTop) {
      topLockState.confirmedId = topLockState.intentId;
      topLockState.confirmedAtTop = true;
      topLockState.pendingOrderRef = null;
      topLockState.pendingOrderOwner = '';
      topLockReason('confirmed', 'confirmed');
      return true;
    }
    topLockState.confirmedAtTop = false;
    topLockState.confirmedId = '';
    return false;
  }

  function topLockFinish(gen, ticket, failed) {
    // Only ever releases ITS OWN ticket. A timed-out or superseded call
    // settling late no longer owns the gate, so it must not free a newer
    // call's ticket or touch any state below.
    if (!hostCallRelease(ticket)) return;
    if (topLockState.ticket === ticket) topLockState.ticket = null;
    topLockState.busy = false;
    // 老代次的回执绝不允许污染新意图的状态：只释放闸，其余什么都不改。
    if (gen !== topLockGeneration) return;
    topLockState.confirmTries = 0;
    if (failed) {
      topLockBlockRetry(topLockState.intentId, 'host-rejected');
      topLockPause('host-rejected');
      return;
    }
    // 'awaiting' 不是 'paused'：这一趟只是还没有拿到证据。下一趟 topLockTick
    // 会用【新鲜的】order 去证明；证不出来（宿主回滚了 / 静默拒绝了）才会转成
    // paused 并永久停掉自动重试。
    topLockReason('unconfirmed-return', 'awaiting');
    topLockInvalidateCaps();
  }

  // 唯一的写宿主调用点。id、fn、顺序全部来自调用前【这一次】的重新解析。
  function topLockCall(gen, rowEl, id, fn, orderRef) {
    var ticket = hostCallTakeTimed(function () {
      topLockFinish(gen, ticket, true);
    });
    if (!ticket) { topLockState.blocked++; return false; }
    topLockState.busy = true;
    topLockState.ticket = ticket;
    // What the call was issued against. A resolve is not a commit: the same
    // array coming back means we are still looking at the pre-update snapshot.
    topLockState.pendingOrderRef = orderRef || null;
    topLockState.pendingOrderOwner = id;
    topLockState.calls++;
    topLockState.maintCalls++;
    var ret;
    try {
      ret = fn(id, true, 0);        // 三参，绝不省略 0（F10）
    } catch (e) {
      topLockState.busy = false;
      topLockState.ticket = null;
      hostCallRelease(ticket);
      topLockState.blocked++;
      if (gen === topLockGeneration) {
        topLockBlockRetry(id, 'host-threw');
        topLockPause('host-threw');
      }
      return false;
    }
    Promise.resolve(ret).then(function () {
      topLockFinish(gen, ticket, false);
    }, function () {
      topLockFinish(gen, ticket, true);
    });
    return true;
  }

  // 用户点击当前锁目标 = 解除。解除【不调用宿主】：不 unpin、不恢复旧位置。
  // 解除只有一次本地写入，所以它不可能与实际状态分裂：写成功则意图在存储和
  // 内存里同时消失，写失败则两者都保持原样并给出可见原因。
  // 记下"用户要锁哪一行"，并重置代次与预算。不调用宿主。
  function topLockPendingIntent(sessionId) {
    if (!topLockStoreSet(sessionId)) {
      topLockReason('storage-write-failed', 'paused');
      return false;
    }
    topLockGeneration++;
    topLockState.generation = topLockGeneration;
    topLockState.intentId = sessionId;
    topLockState.intentSource = 'local';
    topLockState.confirmedId = '';
    topLockState.confirmedAtTop = false;
    // 新的意图 = 新的预算。旧代次欠下的维持次数不跟着过来。
    topLockState.maintBudget = TOPLOCK_MAX_MAINT;
    return true;
  }

  // Releasing is a LOCAL operation and never calls the host. That is what makes
  // "intent and reality cannot split" achievable here: either the one local
  // write succeeds and both sides drop the lock, or it fails and BOTH keep it.
  //
  // It is deliberately NOT gated on the inflight gate. A release is the user's
  // way out; making them wait for a call they cannot cancel would be worse than
  // letting the call finish into an empty intent. What we do NOT do is pretend
  // the call was undone: the generation bump below makes its late settle inert,
  // and the ticket it holds is released only by its own settle.
  function topLockRelease() {
    topLockState.releases++;
    if (!topLockStoreClear()) {
      return topLockPause('storage-write-failed');
    }
    topLockState.intentId = '';
    topLockState.intentSource = '';
    topLockState.confirmedId = '';
    topLockState.confirmedAtTop = false;
    topLockState.pendingOrderRef = null;
    topLockState.pendingOrderOwner = '';
    var rt = topLockRuntime();
    if (rt) { rt.owner = ''; rt.budget = TOPLOCK_MAX_MAINT; rt.reason = ''; }
    topLockState.maintBudget = TOPLOCK_MAX_MAINT;
    topLockGeneration++;
    topLockState.generation = topLockGeneration;
    topLockReason('released', 'released');
    return true;
  }

  function onTopLockActivate(ev, btn, sessionId) {
    topLockState.clicks++;
    // 只有真人手势算数。合成事件（我们自己的恢复点击、探针、诊断）一律拒绝。
    if (!ev || !ev.isTrusted) { topLockState.blocked++; topLockReason('untrusted-click'); return; }
    if (disposed) return;
    // 这两行是【我们自己节点上的】处理：点红按钮不该激活整行、也不该弹开
    // 宿主自己的菜单。宿主自己的 pin / unpin / 拖拽 / 其它菜单一个都没碰。
    if (ev.preventDefault) { try { ev.preventDefault(); } catch (e) {} }
    if (ev.stopPropagation) { try { ev.stopPropagation(); } catch (e) {} }
    if (!btn || !btn.isConnected) { topLockState.blocked++; topLockReason('button-gone'); return; }
    if (sessionId !== btn.getAttribute(TOPLOCK_ID_ATTR)) {
      topLockState.blocked++; topLockReason('row-gone'); return;
    }
    var isTarget = !!topLockState.intentId && sessionId === topLockState.intentId;

    // 虚拟化把节点换给别人之后，这颗按钮必须自己认出来。绝不按任意行去调宿主，
    // 也绝不按一个认不出的行去解除。
    var rowEl = btn.closest ? btn.closest('[data-session-id]') : null;
    if (!rowEl || !rowEl.isConnected || rowEl.getAttribute('data-session-id') !== sessionId) {
      topLockState.blocked++; topLockReason('row-gone'); return;
    }
    // 解除优先于能力、也优先于忙。
    //
    // 之前这里写着 isTarget && !hostCallBusy()，于是"在途时点当前目标"会掉进
    // 下面的 busy 分支，把【同一条】意图重新落盘还顺手补满预算——toggle 看起来
    // 什么都没发生。解除是纯本地操作，闸没有什么可保护的：用户的出路不能取决
    // 于一个他取消不了的调用。我们【不】假装那个调用被撤销：topLockRelease 里
    // 的代次前进会让它的迟到回执变成惰性，而它持有的 ticket 只由它自己释放。
    if (isTarget) {
      topLockInvalidateCaps();
      topLockRelease();
      return;
    }
    return topLockArmIntent(rowEl, sessionId);
  }

  // The red button inlines these two calls where they are; the right-click menu
  // entry calls this. One sequence, one pair of functions, no second copy of any
  // state.
  function topLockReleaseTarget() {
    topLockInvalidateCaps();
    topLockRelease();
  }

  // ONE implementation of "re-resolve, then arm the intent, then trigger one
  // maintenance pass", shared by BOTH entries: the red hover button
  // (onTopLockActivate) and the right-click menu item
  // (onTopLockMenuActivate, in the 到最顶 block).
  //
  // Deliberately one copy. Two copies would eventually disagree about the only
  // question that matters here -- "may we still write the host after the store
  // failed?" -- and they would disagree in the dangerous direction. The two
  // entries differ in exactly three things: the event, their own node, and the
  // isTrusted guard. Everything from the capability downwards is this function.
  function topLockArmIntent(rowEl, sessionId) {
    // 每次点击都重新解析：从不缓存 fiber、fn 或 order 引用（INV-21c）。
    var cap = topmostCapability(rowEl);
    if (!cap.available) {
      topLockState.blocked++;
      topLockReason(cap.reason);
      topLockInvalidateCaps();
      topLockCaps.set(sessionId, { available: false, reason: cap.reason || '', at: topLockState.passes });
      return;
    }
    if (cap.id !== sessionId || cap.source !== 'local') {
      topLockState.blocked++; topLockReason('cap-mismatch'); return;
    }
    // 忙的时候，意图照常更新——那只是一次本地写，永远安全——但绝不并发写
    // 宿主。在途的那一次调用不会被假装撤销：它照样会跑完，只是它的回执已经
    // 属于旧代次，不会再改变任何别的意图的状态。
    if (hostCallBusy()) {
      topLockState.blocked++;
      // The local intent may change while the gate is held -- one localStorage
      // write, always safe. A STORAGE FAILURE must keep its own reason:
      // overwriting it with 'busy'/'locked' would report a lock that was never
      // stored, and would hand a paused row a fresh budget.
      if (!topLockPendingIntent(sessionId)) return;
      topLockReason('busy', 'locked');
      return;
    }
    if (cap.alreadyTop && steadyRawIndex(cap, sessionId) === 0) {
      // 首位不写。已经是最顶的时候再调一次 pinSession 就是多余的宿主写入。
      // 锁顶语义要求 RAW 下标 0：前缀后的首 session 槽（raw[1]）不算首位。
      topLockState.noops++;
      if (!topLockStoreSet(sessionId)) {
        topLockState.blocked++;
        return topLockPause('storage-write-failed');
      }
      topLockState.intentId = sessionId;
      topLockState.intentSource = 'local';
      topLockState.confirmedId = sessionId;
      topLockState.confirmedAtTop = true;
      topLockBudgetReset(sessionId);
      topLockGeneration++;
      topLockState.generation = topLockGeneration;
      topLockReason('confirmed', 'confirmed');
      return;
    }
    // 先存意图，存成功才允许调用宿主。存失败就【一次宿主写都不发生】。
    if (!topLockStoreSet(sessionId)) {
      topLockState.blocked++;
      return topLockPause('storage-write-failed');
    }
    var gen = ++topLockGeneration;
    topLockState.generation = gen;
    topLockState.intentId = sessionId;
    topLockState.intentSource = 'local';
    topLockState.confirmedId = '';
    topLockState.confirmedAtTop = false;
    topLockBudgetReset(sessionId);
    topLockReason('pending-call', 'pending');
    // A first, user-initiated PIN is allowed exactly one trusted call even
    // though the target is not in the pinned order yet -- that absence is the
    // entire point of pinning. The presence gate below guards BACKGROUND work.
    //
    // cap.order rides along on purpose: a Promise resolving is not a commit,
    // and the only proof of a commit is that the array the host's closure reads
    // is a DIFFERENT object from the one this call was issued against. Handing
    // over null here would let a user click be confirmed against the very
    // snapshot that predates it -- which is how a host that quietly ignored the
    // call would still end up showing a solid red arrow.
    return topLockCall(gen, rowEl, sessionId, cap.fn, cap.order);
  }

  // 每趟 apply 末尾跑一次的维持入口。串行、有界、串在已有的 observer / 心跳
  // 上——本模块【不新增任何轮询、interval 或 rAF】。
  function topLockTick() {
    if (disposed) return;
    topLockState.passes++;
    topLockPrune();
    // 存储根本读不到时，理由必须一直是 store-init-failed，不能被下面任何
    // 一趟 idle 覆盖掉。
    if (topLockState.storageBroken) return;
    // The last storage WRITE failed and nothing has succeeded since. Saying
    // 'idle' here would be a lie: the user's click did happen, we just could
    // not record it, and until a write succeeds that is the reason on screen.
    if (topLockState.storageWriteFailed) {
      topLockState.maintBlocked++;
      return topLockPause('storage-write-failed');
    }
    if (!topLockState.intentId) { topLockReason('idle', 'idle'); return; }
    // 维持绝不与用户点击或到最顶并发。忙时的其它锁意图可以安全地更新意图，
    // 但不会并发写宿主。
    if (hostCallBusy()) { topLockState.maintBlocked++; return; }

    var rowEl = topLockIntentRow();
    // The proven view comes from the intent row when it is on screen, otherwise
    // from a witness row. Either way it has to be PROVEN -- proven fiber tree,
    // proven unique hook, proven local source, proven not read-only.
    var view = rowEl ? topLockHostView(rowEl) : topLockTrustedWitness();
    var presence = topLockPresence(view);

    // ---------------------------------------------------------------------
    // THE PRESENCE GATE. Every BACKGROUND write has to pass through here.
    //
    // The previous version only asked this question when the row was missing,
    // so a session the host had just UNPINNED -- row still on screen, its ref
    // no longer in the pinned order -- got silently pinned again by the next
    // tick. Worse, the no-row branch borrowed an arbitrary witness row and
    // treated "its non-empty order does not mention the target" as proof of
    // deletion, which threw the lock away during any view switch.
    //
    // A non-empty order missing the ref is NOT proof that the host finished
    // loading, and it is NOT proof of deletion: a mid-load snapshot looks
    // identical. So neither clearing nor re-pinning may be derived from it. The
    // lock is kept, the reason is the same for every unproven case, and only the
    // user can end it.
    // ---------------------------------------------------------------------
    // The witness path's own verdict on the TARGET, when it is not our row.
    if (view && view.targetReason) {
      topLockState.maintBlocked++;
      return topLockPause(view.targetReason);
    }
    if (presence !== 'present') {
      topLockState.maintBlocked++;
      return topLockPause(topLockPauseReasonFor(presence));
    }
    topLockCaps.set(topLockState.intentId, {
      available: true, reason: 'ok', at: topLockState.passes,
      orderLength: view.order.length, hasOrder: true,
    });
    if (topLockConfirm(view)) { topLockState.confirmTries = 0; return; }   // 已在首位：一次调用都不做

    // 瞬时的视图暂停（view-unstable）自动恢复：上面 presence gate 已重新拿到
    // 【可信】本地 order，且下面正面证明 intent 在 order 里、只是不在 raw[0]
    // （topLockConfirm 也刚返回 false）—— 可信 order 显示 intent 仍在场、只是不在 raw[0]。此时解除 paused，
    // 落入下方现有的有界维护：用【现有】剩余预算扣一格、只做一次宿主写，然后等
    // 【新鲜】order 确认。不补预算、不无限重试。
    // 恢复面故意收窄到 view-unstable 一个原因：order-missing-id 是「宿主把目标
    // unpin 了」，后台补置顶正是 25.1 明令禁止的行为，保持 fail-closed；
    // budget-exhausted / host-rejected / unconfirmed-return / readonly / store /
    // runtime 等【刻意】暂停同样不在这里恢复（下方 topLockRetryBlocked 的闸照旧）。
    if (topLockState.phase === 'paused' && view && view.order
        && topLockState.reason === 'view-unstable') {
      var listedNonZero = false;
      for (var ri = 0; ri < view.order.length; ri++) {
        var it = view.order[ri];
        if (it && it.type === 'session' && String(it.id) === topLockState.intentId) { listedNonZero = ri !== 0; break; }
      }
      if (listedNonZero) {
        var rrt = topLockRuntime();
        if (rrt && rrt.owner === topLockState.intentId) {
          topLockState.confirmTries = 0;
          // 此处【不许】写 'confirmed'：同趟 topLockConfirm 已返回 false，raw[0] 尚未
          // 证实，写 confirmed 会把未到首位的锁顶谎报成已确认，而且绕过单一写点。
          // 'locked' 是未确认的维护中间态：经 topLockReason 写入，topmostLockView.phase
          // 与 topLockState.phase 保持同步；confirmedAtTop 保持 false。确认只发生在
          // 之后那趟【新鲜】order 证明 raw[0] 时（topLockConfirm -> 'confirmed'）。
          topLockReason('locked', 'locked');          // 解除 paused；预算原样不动
        }
      }
    }

    if (topLockState.phase === 'awaiting') {
      topLockState.confirmTries++;
      // 只读的确认窗口：不写宿主。窗口内绝不重发。
      if (topLockState.confirmTries <= TOPLOCK_CONFIRM_TRIES) return;
      topLockState.blocked++;
      topLockBlockRetry(topLockState.intentId, 'unconfirmed-return');
      return topLockPause('unconfirmed-return');
    }
    if (topLockState.phase === 'paused') return;   // 暂停中：等真人重新点一次
    var blocked = topLockRetryBlocked(topLockState.intentId);
    if (blocked) return topLockPause(blocked);
    // A runtime that cannot be persisted is a REFUSAL to maintain, not an
    // invitation to try again: a private budget would be a fresh 3 every pass,
    // which is the exact promise-breaker this runtime exists to prevent.
    var rt = topLockRuntime();
    if (!rt) { topLockState.maintBlocked++; return topLockPause('runtime-unavailable'); }
    if (rt.budget <= 0) {
      // 预算耗尽 = 显式暂停。宿主/用户在跟我们反复抢同一个位置时，这条是
      // 唯一的刹车：没有它就是永久 storm。
      topLockState.maintBlocked++;
      topLockBlockRetry(topLockState.intentId, 'budget-exhausted');
      return topLockPause('budget-exhausted');
    }
    topLockSpendBudget();
    topLockReason('pending-call', 'pending');
    return topLockCall(topLockGeneration, rowEl, topLockState.intentId, view.fn, view.order);
  }
  topLockLoad();

  var timer = window.setInterval(scheduleApply, cfg.intervalMs || 3000);

  var api = {
    cfg: cfg,
    mount: mount,
    apply: apply,
    enforceNoAutoExpand: enforceNoAutoExpand,
    // Read-only view of the pinned-truncation memory, for probes and the
    // daemon log: what the user asked for, how many restores fired so far,
    // which truncation button (if any) is currently in the DOM, and how many
    // times the user has used the collapse escape hatch.
    //
    // The comment above describes pinnedMore below, not newMain.
    // newMain is a separate read-only snapshot of the auto-pin state.
    newMain: newMainSessionsSnapshot,
    pinnedMore: function () {
      var f = pinnedTruncButton();
      return {
        want: pinnedMoreState.want, restored: pinnedMoreState.restored, escapes: pinnedMoreState.escapes,
        button: f ? f.kind : null,
      };
    },
    // Read-only view of the cloud accumulator, so the daemon log can tell
    // "cloud unsupported" apart from "cloud connected but nothing running".
    // evicted is the cumulative count of entries the 64-session ceiling threw
    // away; a non-zero value means some running cloud session may be missing
    // its dot, which is a different problem from a missing event bus.
    cloudState: function () {
      return { subscribed: !!unsubCloud, tracked: cloudState.size, evicted: cloudEvicted, entries: Array.from(cloudState) };
    },
    // READ ONLY capability probe for the "pin to top" menu item. It resolves
    // the host's own handlePinSession hook the same way the menu item does and
    // reports what it found, so an operator can tell "not implemented here"
    // apart from "implemented, but this host does not expose it" without
    // clicking anything. Pass a session id to probe that row; with no argument
    // the first pinned row is used, else the first row on screen.
    //
    // available=false carries the reason: no-handle-pin-session,
    // ambiguous-handle-pin-session, readonly-session, cloud-not-provable,
    // source-not-local:<source>, no-session-row. None of them is ever worked
    // around -- there is no second route.
    topmost: function (sessionId) {
      var row = null;
      if (sessionId) {
        try { row = document.querySelector('[data-session-id="' + String(sessionId) + '"]'); } catch (e) { row = null; }
      }
      if (!row) {
        var sec = document.querySelector('[data-pinned-section]');
        row = (sec && sec.querySelector('[data-session-id]')) || document.querySelector('[data-session-id]');
      }
      var cap = row ? topmostCapability(row) : { available: false, reason: 'no-session-row' };
      return {
        available: cap.available === true,
        reason: cap.reason || '',
        // Same reason, written for a person. The code above stays the machine
        // readable one; this is what the menu item renders.
        reasonText: topmostReasonText(cap.reason || 'no-session-row'),
        id: cap.id || '',
        source: cap.source || '',
        alreadyTop: cap.alreadyTop === true,
        matches: cap.matches || 0,
        orderLength: typeof cap.orderLength === 'number' ? cap.orderLength : -1,
        orderFirst: cap.orderFirst || '',
        injected: topmostState.injected,
        // The second menu item's presence, so "it never appeared" is a number
        // the operator can read rather than something to infer.
        lockInjected: topmostState.lockInjected,
        busy: topmostState.busy,
        clicks: topmostState.clicks,
        calls: topmostState.calls,
        noops: topmostState.noops,
        blocked: topmostState.blocked,
        lastReason: topmostState.lastReason,
        lastClose: topmostState.lastClose,
        lastSessionId: topmostState.lastSessionId,
        // The auto-top corrector's whole budget, in one plain object: it is a
        // machine code and counter only -- no fiber, no DOM node, no function,
        // no session title, no conversation content. unproven is the one that
        // matters in the field: a rising count means the pinned order could not
        // be proven, so nothing was written and the last proven baseline was
        // kept.
        autoTop: {
          passes: autoTopState.passes,
          settleMiss: autoTopState.settleMiss,
          changes: autoTopState.changes,
          calls: autoTopState.calls,
          blocked: autoTopState.blocked,
          refused: autoTopState.refused,
          unproven: autoTopState.unproven,
          deferred: autoTopState.deferred,
          exhausted: autoTopState.exhausted,
          noCandidate: autoTopState.noCandidate,
          alreadyTop: autoTopState.alreadyTop,
          noBaseline: autoTopState.noBaseline,
          budget: autoTopState.budget,
          budgetMax: TOPMOST_AUTOTOP_MAX,
          owner: autoTopState.owner,
          lastId: autoTopState.lastId,
          lastReason: autoTopState.lastReason,
        },
        // The active-session corrector, same shape and same discipline. Its
        // trigger is a STATE change (idle -> running) on a member that is
        // already pinned, NOT a position change, so a plain drag by the user
        // moves no counter except a passing noChange.
        //
        // 'running' is the ONLY bucket that reads as "started a turn". The map
        // arrives with every idle already filtered out, so waiting / paused /
        // error / done are all "present but not running" and none of them
        // promotes -- the comparison is equality, not presence.
        //
        // changes counts EVERY pass where an idle -> running transition was
        // found, at any index: the counter is bumped before the index-0 case
        // is peeled off, so it already contains the already-top transitions.
        // alreadyTop is that index-0 subset (nothing to do, no budget spent),
        // and what is left after it is the set of moves attempted -- calls for
        // the ones that reached the host, refused / blocked / exhausted for the
        // ones that did not. Same contract as autoTop above, whose counters are
        // stepped in the same order: machine code and counters only, no id
        // list, no fiber, no DOM node, no conversation content.
        pinnedPromote: {
          passes: promoteState.passes,
          settleMiss: promoteState.settleMiss,
          changes: promoteState.changes,
          noChange: promoteState.noChange,
          calls: promoteState.calls,
          blocked: promoteState.blocked,
          refused: promoteState.refused,
          unproven: promoteState.unproven,
          deferred: promoteState.deferred,
          exhausted: promoteState.exhausted,
          alreadyTop: promoteState.alreadyTop,
          noBaseline: promoteState.noBaseline,
          budget: promoteState.budget,
          budgetMax: TOPMOST_PROMOTE_MAX,
          lastId: promoteState.lastId,
          lastReason: promoteState.lastReason,
          // 稳态纠正（用户 2026-10-30 规则）的四个新计数：运行中的置顶会话持续
          // 上浮到锁顶之后。既有字段名一个没改，这四个是新增的，daemon 日志自然
          // 带出来，真机核验看的就是它们。
          //   steadyMoves     稳态纠正真正调用宿主写的次数
          //   steadySkipped   稳态判定"已经在目标位"而跳过（零写）的次数
          //   steadyBlocked   落点不可证（视图不可证 / source 不是 local / 锁顶不
          //                   在 raw[0]）而零写的次数
          //   steadyExhausted 同一个 id 连续纠正失败到上限、停止纠正该 id 的次数
          steadyMoves: promoteState.steadyMoves,
          steadySkipped: promoteState.steadySkipped,
          steadyBlocked: promoteState.steadyBlocked,
          steadyExhausted: promoteState.steadyExhausted,
        },
      };
    },
    // READ ONLY snapshot of the minimal 到最顶 diagnostic. Its whole job is to
    // say WHICH gate the real attempts reached -- nomenu / nopopup / connected /
    // retarget / append -- plus what the last right-clicked row looks like from
    // the outside (expando count, anchor shape, root hops). It deliberately
    // carries NO owner resolution of its own, NO DFS mirror and NO popup scan:
    // those were the parts that could disagree with the shipped code, and a
    // diagnostic that can disagree with the thing it diagnoses is worse than no
    // diagnostic.
    //
    // The one exception is the per-attempt popup field, and it is not a
    // re-derivation:
    // it is the loop record the SHIPPED popupForMenu produced during that very
    // attempt, replayed through the same whitelist copy. The collector re-copies
    // it layer by layer so nothing in the payload aliases live state, and it
    // never reads the topmostDiag.popup slot or scans anything again.
    //
    // Its own try/catch: a throw here must never take stats or topmost with it.
    topmostDiag: function () {
      var t0 = topmostDiagNow();
      var out;
      try {
        var row = topmostDiag.row;
        out = {
          available: true,
          schema: 'topmost-diag/1',
          // Always unknown, and that is the honest value: this probe does not
          // observe the popup tree, so it cannot claim to be contemporaneous
          // with any attempt. A later DOM state must never be read back as the
          // reason an earlier attempt failed. What the per-attempt popup field
          // DOES carry is the loop that actually ran during that attempt, which
          // is why it is attached to the attempt and not to this snapshot.
          phase: 'unknown',
          chain: topmostDiag.chain,
          gen: topmostDiag.gen,
          capped: topmostDiag.capped === true,
          attempts: topmostDiagAttemptsCopy(),
          earlyStop: topmostDiag.earlyStop.slice(0, TOPMOST_DIAG_MAX_EARLY),
          row: { present: !!row, connected: row ? !!row.isConnected : false },
          selection: topmostDiagSelection(),
          expando: row ? topmostDiagExpando(row) : { count: 0, family: 'no-row' },
          anchor: row ? topmostDiagAnchor(row) : { count: 0, firstSelf: false, nearestRow: false },
          root: row ? topmostDiagRoot(row) : null,
        };
      } catch (e) {
        out = { available: false, schema: 'topmost-diag/1', error: 'collector-threw' };
      }
      // Overhead is observable, not assumed: "cheap" is a claim, this is a number.
      try { out.durationMs = topmostDiagNow() - t0; } catch (e) { out.durationMs = -1; }
      return out;
    },
    // READ ONLY snapshot of the 红色悬停锁顶 state machine, for the daemon log
    // and for probes. Its whole job is to answer three questions: what the user
    // asked for (intent), where the host's own order actually says it sits
    // (confirmed), and why the machine is not doing anything else (phase +
    // reason). It carries NO fiber, NO DOM node, NO function, NO session title
    // and NO conversation content -- only the intent's own session id, which is
    // the one id this feature is allowed to remember.
    //
    // Its own try/catch: a throw here must never take anything else with it.
    topLock: function () {
      var out;
      try {
        out = {
          available: true,
          schema: 'top-lock/1',
          phase: topLockState.phase,
          reason: topLockState.reason,
          reasonText: topLockReasonText(topLockState.reason),
          intent: topLockState.intentId
            ? { id: topLockState.intentId, source: topLockState.intentSource }
            : null,
          // The position the host's OWN fresh order confirms. Empty string means
          // "not proven right now" -- never "it is at the bottom".
          confirmedId: topLockState.confirmedId,
          confirmedAtTop: topLockState.confirmedAtTop === true,
          generation: topLockState.generation,
          busy: topLockState.busy === true,
          injected: topLockState.injected,
          clicks: topLockState.clicks,
          calls: topLockState.calls,
          noops: topLockState.noops,
          blocked: topLockState.blocked,
          releases: topLockState.releases,
          cleared: topLockState.cleared,
          maintCalls: topLockState.maintCalls,
          maintBudget: topLockState.maintBudget,
          maintBudgetMax: TOPLOCK_MAX_MAINT,
          maintBlocked: topLockState.maintBlocked,
          storageWrites: topLockState.storageWrites,
          storageFailures: topLockState.storageFailures,
          corrupt: topLockState.corrupt,
          // The seam is now wired against the shapes read out of app.asar, and
          // it still fails closed: a row whose strip or title cannot be
          // UNIQUELY identified gets no button, which anchorRefused counts.
          anchorOk: topLockState.anchorOk,
          anchorRefused: topLockState.anchorRefused,
        };
      } catch (e) {
        out = { available: false, schema: 'top-lock/1', error: 'collector-threw' };
      }
      return out;
    },
    // apply()'s return value used to be discarded here, so the paint statistics
    // (rows / painted / removed / unknownIds) were unobservable and a stale-dot
    // regression could not be asserted by any test. Return the paint stats and
    // carry the collapse result inside them.
    refresh: function (nextStatus, newMainSessions, activeRunningMetadata, runningSubagents, nextSideChatSessionIds) {
      cfg.status = nextStatus || {};
      if (nextSideChatSessionIds !== undefined) {
        setSideChatSessionIds(nextSideChatSessionIds);
        cfg.sideChatSessionIds = nextSideChatSessionIds;
      }
      // 第三参：daemon 下发的活跃运行元数据，存进 cfg 供 apply() 转发给上浮段。
      // 第二参承载新建置顶候选，以及缺行恢复所需的当趟资格证明。
      if (newMainSessions !== undefined) {
        newMainSessionsAccept(newMainSessions);
        cfg.newMainSessions = newMainSessions;
      }
      if (activeRunningMetadata !== undefined) cfg.activeRunningMetadata = activeRunningMetadata;
      if (runningSubagents !== undefined) cfg.runningSubagents = runningSubagents;
      var painted = apply();
      var collapse = enforceNoAutoExpand();
      painted.collapse = collapse;
      return painted;
    },
    dispose: function () {
      disposed = true;
      // Unsubscribe from the host event bus first, so a late notify() cannot
      // repopulate the Map we are about to clear. A dangling listener would
      // keep this whole closure (and the Map) alive for the page's lifetime.
      disposeCloud();
      if (typeof clearSuperMenu === 'function') clearSuperMenu();
      if (typeof disposeSuperPins === 'function') disposeSuperPins();
      navHidden.forEach(function (row) { row.removeAttribute('data-mmx-nav-hidden'); });
      navHidden.clear();
      navGroup = null;
      if (navToggle) navToggle.remove();
      if (navAnchor) navAnchor.removeAttribute('data-mmx-nav-anchor');
      try { observer.disconnect(); } catch (e) {}
      try { expandGuardObserver.disconnect(); } catch (e) {}
      window.removeEventListener('mavis:status-refresh', handler);
      try { document.removeEventListener('click', onPinnedMoreClick, true); } catch (e) {}
      try { document.removeEventListener('contextmenu', onContextMenu, true); } catch (e) {}
      try { document.removeEventListener('contextmenu', onSideChatContextMenu, true); } catch (e) {}
      try { if (sideChatMenuObserver) sideChatMenuObserver.disconnect(); } catch (e) {}
      if (typeof sideChatMenuRetry !== 'undefined' && sideChatMenuRetry) { window.clearTimeout(sideChatMenuRetry); sideChatMenuRetry = 0; }
      if (typeof sideChatMenuState !== 'undefined') sideChatMenuState = null;
      if (typeof removeSideChatMenuItems === 'function') removeSideChatMenuItems();
      if (typeof clearSideChatMenuCloseListeners === 'function') clearSideChatMenuCloseListeners();
      for (var tt = 0; tt < topmostTimers.length; tt++) window.clearTimeout(topmostTimers[tt]);
      // Straight after the timer loop, and for the same reason as in
      // onContextMenu: a MutationObserver attached to the document outlives
      // every queued timer, and the loop above cannot reach it. This also
      // unhooks the watch's own click listener, which lives and dies with the
      // watch, and cancels the one timer the loop may not have owned.
      stopTopmostWatch(topmostWatch);
      topmostTimers.length = 0;
      // Second line of defence for the same reason, and for the same reason it
      // is not redundant: the clearTimeout loop above is the one that depends
      // on the id still being in the list, and this one does not depend on it
      // working at all.
      topmostGeneration++;
      clearTopmostItems();
      // The lock's own menu item: our node, in the HOST's overlay, so it has to
      // come out with us or it would outlive the instance inside a cached popup.
      // The selector is written as a literal for the same reason the lock
      // buttons below are: this teardown is sliced on its own by the suites.
      var topLockMenuItems = document.querySelectorAll('[data-mmx-toplock-menu]');
      for (var tm = 0; tm < topLockMenuItems.length; tm++) topLockMenuItems[tm].remove();
      topmostDiagDispose();
      window.clearInterval(timer);
      if (rafId) { try { cancelAnimationFrame(rafId); } catch (e) {} rafId = 0; }
      pending = false;
      var dots = document.querySelectorAll('[' + MARK + ']');
      for (var i = 0; i < dots.length; i++) dots[i].remove();
      // 红色悬停锁顶按钮：只摘【我们自己挂的节点】，选择器字面量写死在这里，
      // 不用常量，是为了让这段 teardown 单独拿出来也能编译（离线套件按块切片）。
      // 我们的监听器全部绑在按钮节点自己身上，节点被摘掉监听器随之消失，
      // 所以这里不需要任何额外的事件解绑。
      var lockBtns = document.querySelectorAll('[data-mmx-toplock]');
      for (var lb = 0; lb < lockBtns.length; lb++) lockBtns[lb].remove();
      // 自有 scoped CSS 与 reserve 标记也是"我们挂上去的"，dispose 必须一起摘，
      // 否则重新注入会叠加出第二份 margin。选择器写死成字面量，同上。
      var lockTitles = document.querySelectorAll('[data-mmx-toplock-reserve]');
      for (var lt = 0; lt < lockTitles.length; lt++) lockTitles[lt].removeAttribute('data-mmx-toplock-reserve');
      var lockStrips = document.querySelectorAll('[data-mmx-toplock-strip]');
      for (var ls = 0; ls < lockStrips.length; ls++) lockStrips[ls].removeAttribute('data-mmx-toplock-strip');
      var lockMounts = document.querySelectorAll('[data-mmx-toplock-mount]');
      for (var lm = 0; lm < lockMounts.length; lm++) lockMounts[lm].removeAttribute('data-mmx-toplock-mount');
      var lockStyle = document.querySelector('[data-mmx-toplock-style]');
      if (lockStyle) lockStyle.remove();
      var summary = document.getElementById(SUMMARY_ID);
      if (summary) summary.remove();
      var less = document.getElementById(PINNED_LESS_ID);
      if (less) less.remove();
      var st = document.getElementById(cfg.styleId);
      if (st) st.remove();
      var restored = 0;
      touched.forEach(function (row) {
        if (row && row.isConnected) { row.style.position = ''; restored++; }
      });
      touched.clear();
      delete window[GLOBAL];
      return { removed: dots.length, restored: restored, disposed: true };
    },
  };

  window[GLOBAL] = api;
  if (cfg.newMainSessions !== undefined) newMainSessionsAccept(cfg.newMainSessions);
  setSideChatSessionIds(cfg.sideChatSessionIds);
  var initial = apply();
  var collapseResult = enforceNoAutoExpand();
  return { ok: true, initial: initial, collapse: collapseResult, cloud: cloudSub };
}
`;

export function buildBootstrapExpression(cfg) {
  const full = {
    mark: MARK,
    styleId: STYLE_ID,
    global: GLOBAL,
    summaryId: SUMMARY_ID,
    offsetX: 4,
    intervalMs: 3000,
    scope: '',
    showDone: false,
    collapseOnStart: true,
    // Hoist running rows to the top of their list. Rows are relocated with
    // insertBefore and the host's styles are never touched, so React never
    // loses a child.
    //
    // DEFAULT ON since 2026-10-02. This is the behaviour the user asked for,
    // and burying it behind an opt-in flag meant the launcher (which passes no
    // reorder flag at all) always ran with it off, so "running rows are not
    // hoisted" got reported as a bug. daemon.mjs owns the real switch;
    // --no-reorder is the escape hatch.
    //
    // This page-side literal is only a fallback for the case where no cfg
    // arrives. ...cfg is spread AFTER these defaults and the daemon always
    // sends an explicit boolean, so the daemon's value is what actually runs.
    //
    // Why the escape hatch still has to exist: turning the host's list
    // container into display:flex is not a local change. Measured 2026-10-02,
    // an early loose version of the container test marked 87 elements (not 1),
    // and forcing 87 nested boxes into flex column drove the renderer into a
    // reflow loop -- the page pinned a core at ~56% and stopped answering
    // Runtime.evaluate entirely. That incident is why the REORDER_MAX_ROOTS
    // gate in the page function must not be raised. The shipped code never
    // sets display:flex; it only moves nodes.
    reorder: true,
    // Shared defaults for host and super-pinned selections. CLI overrides still win.
    activeBg: 'light-dark(#b91c1c,#fca5a5)',
    activeBgHover: 'light-dark(#991b1b,#fecaca)',
    activeBar: 'light-dark(#2876d9,#75b6ff)',
    status: {},
    // 活跃运行元数据（daemon 下发的 { id, activeRunningSequence, activeRunningSinceMs,
    // sortable } 数组）。缺省空数组，调用方显式给值时覆盖。
    activeRunningMetadata: [],
    sideChatSessionIds: [],
    // A13: 服务器侧时间。daemon 在每一次注入时把当时的时间带进来，页面用它初始化
    // lastRefreshAt。缺省就是 undefined，页面退回"注入那一刻的页面时间"——那正是
    // 没有 daemon 时（手动注入、离线套件）该有的行为。
    sentAt: 0,
    runningSubagents: 0,
    ...cfg,
  };
  return `(${PAGE_FN})(${JSON.stringify(full)})`;
}

export function buildRefreshExpression(statusMap, newMainSessions, activeRunningMetadata, runningSubagents, sideChatSessionIds) {
  // topmost is a pure READ of the page: it resolves the host's own pin hook and
  // reports what it found, it never pins anything. It rides along with the
  // periodic refresh so the daemon log carries the capability and its reason
  // without anybody having to click a menu.
  //
  // A13: the server timestamp is written onto the api object BEFORE a.refresh()
  // runs, and the page reads it exactly once and clears it. If this daemon dies
  // the field simply stops being written, the page's lastRefreshAt ages past
  // STALE_AFTER_MS and the summary bar says so -- which is the only honest
  // thing the page can say, since the dots it is showing are exactly the ones
  // the host last told it about. The write is guarded: an older host whose api
  // object is frozen must degrade to "no timestamp", never to a thrown refresh.
  //
  // The new-main-session payload rides along as the SECOND argument of
  // a.refresh(). The one-argument call is byte-for-byte what it always was, so
  // every old caller (selftest, the offline suites, manual injection) keeps
  // working unchanged; the page side that reads the second argument is a
  // separate change and may simply ignore it until then.
  // 2026-12-20 更新：页面侧 refresh 已接入第二参（调用 newMainSessionsAccept 并同步 cfg.newMainSessions），不再忽略；单参旧调用仍兼容。
  const args = [JSON.stringify(statusMap)];
  if (newMainSessions !== undefined || activeRunningMetadata !== undefined || runningSubagents !== undefined || sideChatSessionIds !== undefined)
    args.push(JSON.stringify(newMainSessions) ?? 'undefined');
  if (activeRunningMetadata !== undefined || runningSubagents !== undefined || sideChatSessionIds !== undefined)
    args.push(JSON.stringify(activeRunningMetadata) ?? 'undefined');
  if (runningSubagents !== undefined || sideChatSessionIds !== undefined)
    args.push(JSON.stringify(runningSubagents) ?? 'undefined');
  if (sideChatSessionIds !== undefined) args.push(JSON.stringify(sideChatSessionIds));
  return `(function(){var a=window.${GLOBAL};if(!a)return {ok:false,reason:'not-installed'};try{a.__sentAt=Date.now();}catch(e){}return {ok:true,stats:a.refresh(${args.join(',')}),topmost:a.topmost(),topmostDiag:(function(){try{return a.topmostDiag();}catch(e){return {available:false,error:'collector-threw'};}})()};})()`;
}

export function buildDisposeExpression() {
  return `(function(){var a=window.${GLOBAL};if(!a)return {ok:true,removed:0,reason:'not-installed'};return {ok:true,removed:a.dispose().removed};})()`;
}

/** Read-only probe: tells us what the real DOM actually looks like. */
export function buildProbeExpression() {
  return `(function(){
    var rows = document.querySelectorAll('[data-session-id]');
    var sample = [];
    for (var i = 0; i < Math.min(rows.length, 5); i++) {
      var r = rows[i];
      sample.push({
        id: r.getAttribute('data-session-id'),
        tag: r.tagName,
        className: String(r.getAttribute('class') || '').slice(0, 160),
        text: String(r.textContent || '').trim().slice(0, 60),
        inPinned: !!r.closest('[data-pinned-section]'),
        parentClass: String((r.parentElement && r.parentElement.getAttribute('class')) || '').slice(0, 120),
      });
    }
    var pinned = document.querySelectorAll('[data-pinned-section] [data-session-id]').length;
    return {
      url: location.href,
      title: document.title,
      totalRows: rows.length,
      pinnedRows: pinned,
      hasPinnedSection: !!document.querySelector('[data-pinned-section]'),
      sample: sample,
    };
  })()`;
}
