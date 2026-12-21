// mmx-status :: test-side-chat-origin.mjs
//
// Regression tests for mapping hidden side-chat branch sessions onto their
// visible origin session (SIDE_CHAT_SQL + refresh mapping in lib/status-db.mjs).
// Hermetic: stub statements only, plus one node:sqlite(':memory:') run of the
// real SIDE_CHAT_SQL.

import { StatusDb, BUCKET, SIDE_CHAT_SQL } from './lib/status-db.mjs';
import { DatabaseSync } from 'node:sqlite';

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

const T0 = 1700000000000;
const ORIGIN = 'mvs_origin_visible';
const SIDE_A = 'session_side_a';
const SIDE_B = 'session_side_b';

function srow(over = {}) {
  return {
    id: ORIGIN,
    status: 'idle',
    title: '主会话',
    err: null,
    outcome: null,
    createdAtMs: T0,
    parentSessionId: null,
    sessionKind: 'conversation',
    visibility: 'visible',
    archived: 0,
    ...over,
  };
}

function sideExtra(originId) {
  return JSON.stringify({ sideChatOrigin: { mainSessionId: originId }, titleSource: 'auto' });
}

function sideChatRow(id, originId = ORIGIN, over = {}) {
  return { id, extra: sideExtra(originId), visibility: 'hidden', archived: 0, ...over };
}

function activeRow(over = {}) {
  return {
    id: SIDE_A,
    vrows: 1,
    turns: 1,
    startedMs: T0 + 100,
    irows: 1,
    ingressTurns: 1,
    seq: 5,
    acceptedAtMs: T0 + 90,
    ...over,
  };
}

function stubDb({ rows = [], sideChats = [], activeRows = [], childRows = [], bgRows = [] } = {}) {
  const db = Object.create(StatusDb.prototype);
  db.path = ':memory:';
  db.includeAborted = false;
  db.db = null;
  db._map = new Map();
  db._metadata = [];
  db._activeRunning = [];
  db._sideChatOrigins = new Map();
  db.waitingDetail = new Map();
  db.runningSubagents = 0;
  db._stmtSessions = { all: () => rows };
  db._stmtSideChat = { all: () => sideChats };
  db._stmtActiveRunning = { all: () => activeRows };
  db._stmtChildRunning = { all: () => childRows };
  db._stmtBgRunning = { all: () => bgRows };
  return db;
}

// ---------------------------------------------------------------------------
console.log('\n=== 1. 隐藏侧边对话 running -> origin running + active 派生 ===');
{
  const db = stubDb({
    rows: [srow(), srow({ id: SIDE_A, visibility: 'hidden', sessionKind: 'branch', status: 'started' })],
    sideChats: [sideChatRow(SIDE_A)],
    activeRows: [activeRow({ id: SIDE_A, startedMs: T0 + 500, seq: 7 })],
  });
  db.refresh();
  const snap = db.snapshot();
  check('1.1 origin bucket=running', db._map.get(ORIGIN).bucket === BUCKET.running);
  check('1.2 snapshot origin=running', snap[ORIGIN] === BUCKET.running);
  check('1.3 侧边对话自己的 bucket 仍为 running', db._map.get(SIDE_A).bucket === BUCKET.running);
  const meta = db.activeRunningMetadata();
  const origins = meta.filter((r) => r.id === ORIGIN);
  check('1.4 active 里 origin 只有一条', origins.length === 1, `len=${origins.length}`);
  check('1.5 origin 记录 sortable=true', origins[0] && origins[0].sortable === true);
  check('1.6 origin since/seq 等于侧边对话记录',
    origins[0] && origins[0].activeRunningSinceMs === T0 + 500 && origins[0].activeRunningSequence === 7);
  check('1.7 隐藏侧边对话自身记录保留', meta.some((r) => r.id === SIDE_A));
  check('1.8 active 无重复 id', new Set(meta.map((r) => r.id)).size === meta.length);
}

// ---------------------------------------------------------------------------
console.log('\n=== 2. 侧边对话 waiting（子 task）-> origin waiting ===');
{
  const side = srow({ id: SIDE_A, visibility: 'hidden', sessionKind: 'branch', status: 'idle' });
  const task = srow({ id: 'task_1', visibility: 'hidden', sessionKind: 'task', parentSessionId: SIDE_A, status: 'started' });
  const db = stubDb({
    rows: [srow(), side, task],
    sideChats: [sideChatRow(SIDE_A)],
    childRows: [{ p: SIDE_A }],
  });
  db.refresh();
  check('2.1 origin bucket=waiting', db._map.get(ORIGIN).bucket === BUCKET.waiting);
  check('2.2 snapshot origin=waiting', db.snapshot()[ORIGIN] === BUCKET.waiting);
  check('2.3 origin 带 waiting 明细', StatusDb.isWaiting(db._map.get(ORIGIN).waiting));
  check('2.4 waitingDetail 里能找到 origin', db.waitingDetail.has(ORIGIN));
  check('2.5 侧边对话自身也是 waiting', db._map.get(SIDE_A).bucket === BUCKET.waiting);
}

// ---------------------------------------------------------------------------
console.log('\n=== 2b. origin 自身 waiting 明细与侧边对话 waiting 明细合并计数 ===');
{
  const db = stubDb({
    rows: [
      srow(),
      srow({ id: SIDE_A, visibility: 'hidden', sessionKind: 'branch', status: 'idle' }),
    ],
    sideChats: [sideChatRow(SIDE_A)],
    childRows: [{ p: ORIGIN }, { p: SIDE_A }],
    bgRows: [
      { o: ORIGIN, kind: 'subagent', n: 1 },
      { o: SIDE_A, kind: 'subagent', n: 1 },
    ],
  });
  db.refresh();
  const own = db.waitingDetail.get(ORIGIN);
  check('2b.1 origin waiting 明细为自身 + 侧边对话计数之和',
    own && own.subagent === 4 && own.bash === 0, JSON.stringify(own));
  check('2b.2 origin bucket=waiting 且带合并明细',
    db._map.get(ORIGIN).bucket === BUCKET.waiting &&
    db._map.get(ORIGIN).waiting.subagent === 4);
  check('2b.3 侧边对话自身明细仍为 2 不重复累加',
    db.waitingDetail.get(SIDE_A).subagent === 2);
}

// ---------------------------------------------------------------------------
console.log('\n=== 3. 已提升为可见会话（visibility=visible 且带 sideChatOrigin）不映射 ===');
{
  // 真实查询用 visibility != 'visible' 过滤；这里用内存库验证 SQL，refresh 用查询结果模拟
  const mem = new DatabaseSync(':memory:');
  mem.exec('CREATE TABLE local_runtime_sessions (session_id TEXT, extra_data_json TEXT, archived INTEGER, visibility TEXT)');
  const ins = mem.prepare('INSERT INTO local_runtime_sessions VALUES (?, ?, ?, ?)');
  ins.run(SIDE_A, sideExtra(ORIGIN), 0, 'hidden');
  ins.run('session_promoted', sideExtra(ORIGIN), 0, 'visible');
  ins.run('session_plain', JSON.stringify({ titleSource: 'auto' }), 0, 'hidden');
  ins.run('session_arch', sideExtra(ORIGIN), 1, 'hidden');
  const rows = mem.prepare(SIDE_CHAT_SQL).all();
  check('3.1 SQL 只返回未归档隐藏且带 sideChatOrigin 的行',
    rows.length === 1 && rows[0].id === SIDE_A, JSON.stringify(rows.map((r) => r.id)));
  mem.close();

  const db = stubDb({
    rows: [
      srow(),
      srow({ id: 'session_promoted', visibility: 'visible', sessionKind: 'branch', status: 'started' }),
    ],
    sideChats: [sideChatRow('session_promoted', ORIGIN, { visibility: 'visible' })],
    activeRows: [activeRow({ id: 'session_promoted', startedMs: T0 + 100, seq: 5 })],
  });
  db.refresh();
  check('3.2 可见分支不映射到 origin（origin 仍 idle）', db._map.get(ORIGIN).bucket === BUCKET.idle);
  check('3.3 可见分支不产生派生 active origin', !db.activeRunningMetadata().some((r) => r.id === ORIGIN));
}

// ---------------------------------------------------------------------------
console.log('\n=== 4. 多侧边对话：单条 origin 记录、较晚 since、running 优先 waiting ===');
{
  const db = stubDb({
    rows: [
      srow(),
      srow({ id: SIDE_A, visibility: 'hidden', sessionKind: 'branch', status: 'started' }),
      srow({ id: SIDE_B, visibility: 'hidden', sessionKind: 'branch', status: 'started' }),
    ],
    sideChats: [sideChatRow(SIDE_A), sideChatRow(SIDE_B)],
    activeRows: [
      activeRow({ id: SIDE_A, startedMs: T0 + 100, seq: 5 }),
      activeRow({ id: SIDE_B, startedMs: T0 + 200, seq: 6 }),
    ],
  });
  db.refresh();
  const meta = db.activeRunningMetadata().filter((r) => r.id === ORIGIN);
  check('4.1 同一 origin 只有一条 active 记录', meta.length === 1, `len=${meta.length}`);
  check('4.2 取较晚 activeRunningSinceMs', meta[0] && meta[0].activeRunningSinceMs === T0 + 200);
  check('4.3 同步取较晚记录的 seq', meta[0] && meta[0].activeRunningSequence === 6);
  check('4.4 sortable=true', meta[0] && meta[0].sortable === true);

  const db2 = stubDb({
    rows: [
      srow(),
      srow({ id: SIDE_A, visibility: 'hidden', sessionKind: 'branch', status: 'started' }),
      srow({ id: SIDE_B, visibility: 'hidden', sessionKind: 'branch', status: 'idle' }),
    ],
    sideChats: [sideChatRow(SIDE_A), sideChatRow(SIDE_B)],
    activeRows: [activeRow({ id: SIDE_A, startedMs: T0 + 100, seq: 5 })],
    childRows: [{ p: SIDE_B }],
  });
  db2.refresh();
  check('4.5 running 优先 waiting', db2._map.get(ORIGIN).bucket === BUCKET.running);
  check('4.6 running origin 不挂 waiting 明细', !db2._map.get(ORIGIN).waiting);
}

// ---------------------------------------------------------------------------
console.log('\n=== 5. origin 自己也在跑：合并为一条，since 取较晚 ===');
{
  const db = stubDb({
    rows: [
      srow({ status: 'started' }),
      srow({ id: SIDE_A, visibility: 'hidden', sessionKind: 'branch', status: 'started' }),
    ],
    sideChats: [sideChatRow(SIDE_A)],
    activeRows: [
      activeRow({ id: ORIGIN, startedMs: T0 + 900, seq: 9 }),
      activeRow({ id: SIDE_A, startedMs: T0 + 200, seq: 6 }),
    ],
  });
  db.refresh();
  const meta = db.activeRunningMetadata().filter((r) => r.id === ORIGIN);
  check('5.1 origin 仍只有一条记录', meta.length === 1, `len=${meta.length}`);
  check('5.2 保留较晚的 origin since/seq',
    meta[0] && meta[0].activeRunningSinceMs === T0 + 900 && meta[0].activeRunningSequence === 9);
  check('5.3 sortable=true', meta[0] && meta[0].sortable === true);

  const db2 = stubDb({
    rows: [
      srow({ status: 'started' }),
      srow({ id: SIDE_A, visibility: 'hidden', sessionKind: 'branch', status: 'started' }),
    ],
    sideChats: [sideChatRow(SIDE_A)],
    activeRows: [
      // origin 自己的 ingress 不唯一 -> sortable=false、seq=null，但 since 较晚
      activeRow({ id: ORIGIN, startedMs: T0 + 900, irows: 2, seq: null }),
      activeRow({ id: SIDE_A, startedMs: T0 + 200, seq: 6 }),
    ],
  });
  db2.refresh();
  const m2 = db2.activeRunningMetadata().filter((r) => r.id === ORIGIN);
  check('5.4 origin 自身不可靠时采用派生记录字段（since/seq/sortable）', m2.length === 1 &&
    m2[0].activeRunningSinceMs === T0 + 200 && m2[0].activeRunningSequence === 6 &&
    m2[0].sortable === true);

  // origin 自身 seq 与另一个可见会话碰撞 -> 两边被现有碰撞规则降级，
  // 即使它的 since 更晚，也绝不能把它的字段抬成 sortable。
  const db3 = stubDb({
    rows: [
      srow({ status: 'started' }),
      srow({ id: 'mvs_other_visible', status: 'started' }),
      srow({ id: SIDE_A, visibility: 'hidden', sessionKind: 'branch', status: 'started' }),
    ],
    sideChats: [sideChatRow(SIDE_A)],
    activeRows: [
      activeRow({ id: ORIGIN, startedMs: T0 + 900, seq: 4 }),
      activeRow({ id: 'mvs_other_visible', startedMs: T0 + 800, seq: 4 }),
      activeRow({ id: SIDE_A, startedMs: T0 + 200, seq: 6 }),
    ],
  });
  db3.refresh();
  const m3 = db3.activeRunningMetadata().filter((r) => r.id === ORIGIN);
  check('5.5 origin seq 碰撞降级 + 侧边对话较早 -> 输出派生字段且 sortable=true',
    m3.length === 1 && m3[0].activeRunningSinceMs === T0 + 200 &&
    m3[0].activeRunningSequence === 6 && m3[0].sortable === true);
  check('5.6 碰撞的另一个会话保持降级 sortable=false',
    db3.activeRunningMetadata().find((r) => r.id === 'mvs_other_visible').sortable === false);
}

// ---------------------------------------------------------------------------
console.log('\n=== 6. 坏 JSON / 缺 origin / 自引用 / origin 不可见或不存在 -> 忽略不抛 ===');
{
  const bad = [
    { id: 'session_badjson', extra: '{not json' },
    { id: 'session_noorg', extra: JSON.stringify({ titleSource: 'auto' }) },
    { id: 'session_self', extra: sideExtra('session_self') },
    { id: 'session_missing', extra: sideExtra('mvs_not_here') },
    { id: 'session_hidden_origin', extra: sideExtra('mvs_hidden_origin') },
  ];
  let threw = null;
  let db;
  try {
    db = stubDb({
      rows: [
        srow(),
        srow({ id: 'mvs_hidden_origin', visibility: 'hidden', sessionKind: 'branch', status: 'idle' }),
        ...bad.map((b) => srow({ id: b.id, visibility: 'hidden', sessionKind: 'branch', status: 'started' })),
      ],
      sideChats: bad,
    });
    db.refresh();
  } catch (e) { threw = e; }
  check('6.1 坏输入不抛异常', threw === null, threw ? threw.message : '');
  check('6.2 origin 未被污染（仍 idle）', db && db._map.get(ORIGIN).bucket === BUCKET.idle);
  check('6.3 sideChatOrigins 为空', db && db._sideChatOrigins.size === 0);
  check('6.4 active 里没有派生 origin 记录', db && !db.activeRunningMetadata().some((r) => r.id === ORIGIN));
}

// ---------------------------------------------------------------------------
console.log('\n=== 7. 侧边对话 error/paused/done 不覆盖 origin 状态 ===');
{
  for (const [label, sideStatus, sideOutcome, originOver] of [
    ['error', 'error', null, { status: 'idle', outcome: 'completed' }],
    ['paused', 'interrupted', null, { status: 'idle', outcome: 'completed' }],
    ['done', 'idle', 'completed', { status: 'idle', outcome: 'completed' }],
  ]) {
    const db = stubDb({
      rows: [
        srow(originOver),
        srow({ id: SIDE_A, visibility: 'hidden', sessionKind: 'branch', status: sideStatus, outcome: sideOutcome }),
      ],
      sideChats: [sideChatRow(SIDE_A)],
    });
    db.refresh();
    check(`7.${label} 不覆盖 origin done`, db._map.get(ORIGIN).bucket === BUCKET.done);
    check(`7.${label} 不产生派生 active origin`, !db.activeRunningMetadata().some((r) => r.id === ORIGIN));
  }
}

// ---------------------------------------------------------------------------
console.log('\n=== 7b. 优先级：sidechat running vs origin paused/live-error ===');
{
  const dbPaused = stubDb({
    rows: [srow({ status: 'interrupted' }), srow({ id: SIDE_A, visibility: 'hidden', sessionKind: 'branch', status: 'started' })],
    sideChats: [sideChatRow(SIDE_A)],
    activeRows: [activeRow({ id: SIDE_A, startedMs: T0 + 100, seq: 5 })],
  });
  dbPaused.refresh();
  check('7b.1 origin paused 被更高的 running 覆盖', dbPaused._map.get(ORIGIN).bucket === BUCKET.running);

  const dbErr = stubDb({
    rows: [srow({ status: 'error' }), srow({ id: SIDE_A, visibility: 'hidden', sessionKind: 'branch', status: 'started' })],
    sideChats: [sideChatRow(SIDE_A)],
    activeRows: [activeRow({ id: SIDE_A, startedMs: T0 + 100, seq: 5 })],
  });
  dbErr.refresh();
  check('7b.2 origin LIVE error 不被 running 覆盖', dbErr._map.get(ORIGIN).bucket === BUCKET.error);
  check('7b.2b origin LIVE error 时不派生 activeRunningMetadata',
    !dbErr.activeRunningMetadata().some((r) => r.id === ORIGIN));

  const dbErrWait = stubDb({
    rows: [srow({ status: 'error' }), srow({ id: SIDE_A, visibility: 'hidden', sessionKind: 'branch', status: 'idle' })],
    sideChats: [sideChatRow(SIDE_A)],
    childRows: [{ p: SIDE_A }],
  });
  dbErrWait.refresh();
  check('7b.3 origin LIVE error 不被 waiting 覆盖', dbErrWait._map.get(ORIGIN).bucket === BUCKET.error);
}

// ---------------------------------------------------------------------------
console.log('\n=== 8. 无 sideChatOrigin 的普通隐藏分支不误伤 ===');
{
  const db = stubDb({
    rows: [
      srow(),
      srow({ id: SIDE_A, visibility: 'hidden', sessionKind: 'branch', status: 'started' }),
    ],
    sideChats: [],
    activeRows: [activeRow({ id: SIDE_A, startedMs: T0 + 100, seq: 5 })],
  });
  db.refresh();
  check('8.1 origin 保持 idle', db._map.get(ORIGIN).bucket === BUCKET.idle);
  check('8.2 origin 不在 snapshot', !(ORIGIN in db.snapshot()));
  check('8.3 active 仅保留原记录', db.activeRunningMetadata().length === 1 &&
    db.activeRunningMetadata()[0].id === SIDE_A);
}

console.log(`\nTOTAL pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
