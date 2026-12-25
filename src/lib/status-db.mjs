// mmx-status :: lib/status-db.mjs
// Read-only accessor for MiniMax Code's local session database.
// Uses node:sqlite (Node >= 22.5) opened in read-only mode so the running
// desktop client is never blocked or mutated.

import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export const DEFAULT_DB = path.join(os.homedir(), '.minimax', 'v2', 'sqlite', 'runtime-state.sqlite');

/**
 * Status vocabulary, mapped to the three colours the user asked for.
 *
 * There is no `paused` value in the schema, so the bucket is built from the
 * real vocabulary, cross-checked against the live database:
 *
 *   started      (4)      -> running   a turn is executing right now
 *   interrupted  (112)    -> paused    runtime restarted mid-turn, turn never finished
 *   aborted      (168)    -> (none)    the user cancelled it: a TERMINAL state, not paused
 *   error        (62)     -> error
 *   idle         (1179)   -> (none)    finished or never started
 *
 * `aborted` is deliberately NOT yellow by default: showing 168 cancelled
 * sessions as "paused" buries the 112 that genuinely need attention. Pass
 * includeAborted=true to light them up as well.
 */
export const BUCKET = {
  running: 'running', // started
  // The session itself is not executing a turn, but a sub agent it OWNS still
  // is. Measured on the live database (2026-10-02):
  //   - a running sub agent row has parent_session_id = <parent> AND
  //     status='started' AND archived=0; once it finishes it turns into
  //     idle / aborted / interrupted, so the predicate self-expires.
  //   - local_runtime_background_tasks holds owner_session_id + status +
  //     ended_at_ms, and kind is either 'bash' or 'subagent'. Every row with
  //     status='running' had ended_at_ms IS NULL, and every terminal row had
  //     it non-NULL, so the two conditions are equivalent and we keep both.
  //
  // The kind='subagent' filter is load-bearing, not an optimisation. Measured
  // on the live data: with the filter omitted, 3 of the 5 started sessions were
  // marked waiting when all they had was a background SHELL command running --
  // a 75% false-positive rate. bash outnumbers subagent 7631 to 377, so
  // "something of mine is running" is almost always a shell, not a sub agent.
  // The user asked for the sub agent case, not the "I left a build running"
  // case.
  //
  // Measured, and the reason this stays a plain ended_at_ms test with no TTL:
  // a running subagent row has NO heartbeat. 24 s of sampling left its
  // updated_at_ms byte-identical while bash rows kept advancing. So
  // updated_at_ms must never be used to expire a task, and a TTL here would
  // kill long but perfectly legitimate waits. An orphan row left by a crashed
  // host would show yellow forever; that is the safer failure direction.
  //
  // Deliberately NOT gated on REQUIRING the parent to be 'started': the case the
  // user actually asked for is the turn having ENDED and the sub agent still
  // going, where the parent reads as 'idle' and the work is invisible. Two such
  // sessions were measured on the live data; requiring 'started' would drop
  // exactly the rows this bucket was added to expose.
  //
  // It IS gated on the parent NOT BEING 'started' -- see applyWaitingOverlay.
  // "Not required to be started" is not the same claim as "started is ignored",
  // and reading it as the latter is what made the root session paint yellow
  // while it was actively working.
  waiting: 'waiting',
  paused: 'paused', // interrupted
  error: 'error', // error | failed
  done: 'done', // idle + completed
  idle: 'idle', // everything else, no dot
};

const RUNNING = new Set(['started']);
const INTERRUPTED = new Set(['interrupted']);
const ABORTED = new Set(['aborted']);
const ERROR = new Set(['error', 'failed']);

/**
 * Precedence: the CURRENT status decides first; the leftover fields only fill
 * in after it has said nothing.
 *
 * This order is load-bearing and it was wrong once (README §15.16.3 /
 * 1003.md §14.30.3). It used to open with
 *     if (ERROR.has(status) || terminalOutcome === 'failed') return error;
 * which merged a LIVE status with a SUPPLEMENTARY field into ONE branch, and
 * that branch ran ahead of started / interrupted / aborted. The measured
 * consequence: a session reading status='started' right now, carrying a
 * terminal_outcome='failed' left over from its previous turn, painted RED;
 * interrupted went red instead of orange; aborted went red instead of showing
 * nothing at all. A user watching a green row flip to red had no way to tell
 * "this just failed" from "it failed last time and is working now" -- and the
 * second one is what was actually true.
 *
 * The current status is therefore read FIRST and in full:
 *
 *   1. error | failed              live failure; nothing overrides it
 *   2. started                     running
 *   3. interrupted                 paused
 *   4. aborted                     terminal cancel; includeAborted lights paused
 *   5. idle + completed            done  -- deliberately ABOVE the two leftover
 *                                           fields, so a leftover error_message
 *                                           on a finished session stops being red
 *   6. terminal_outcome='failed'   error (kept: idle + failed is still red)
 *   7. error_message               error (kept: a bare idle + error_message is
 *                                           still red)
 *   8. otherwise                   idle  (no dot)
 *
 * Steps 1-4 are mutually exclusive -- the four Sets do not overlap -- so their
 * relative order carries no behaviour. What carries behaviour is that all four
 * sit ABOVE 5-7. Steps 6 and 7 are preserved on purpose: they are the existing
 * base policy for a session whose own status says nothing, not a defect
 * (README §15.16.3 rows 7 and 8, locked by selftest).
 *
 * The waiting overlay is deliberately untouched. It keys off the CORRECT bucket
 * produced here, and keeps protecting running / paused / LIVE error -- which is
 * exactly what it should protect now that the buckets it sees are the right ones.
 */
export function bucketFor({ status, terminalOutcome, hasErrorMessage, includeAborted = false }) {
  if (ERROR.has(status)) return BUCKET.error;
  if (RUNNING.has(status)) return BUCKET.running;
  if (INTERRUPTED.has(status)) return BUCKET.paused;
  if (ABORTED.has(status)) return includeAborted ? BUCKET.paused : BUCKET.idle;
  if (status === 'idle' && terminalOutcome === 'completed') return BUCKET.done;
  if (terminalOutcome === 'failed') return BUCKET.error;
  if (hasErrorMessage) return BUCKET.error;
  return BUCKET.idle;
}

/**
 * The one sessions query. Exported so the offline test can run the REAL
 * statement against node:sqlite(':memory:') instead of a hand-written copy
 * that could drift away from this one.
 *
 * The metadata columns (created_at_ms, parent_session_id, session_kind,
 * visibility, archived) ride along in the SAME select as the status columns:
 * one read per refresh, no extra query, no change to the WHERE clause and no
 * change to the status mapping. The status snapshot still hides idle rows, so
 * a brand new conversation is invisible in it; this extra channel is what
 * makes "new" observable. Classification (root vs child vs task) is NOT done
 * here -- the DB layer only reports columns.
 *
 * The WHERE clause still filters `s.archived = 0`, so these are the rows that
 * are unarchived RIGHT NOW. That is a current-state filter, not a history: a
 * row that is un-archived later comes back into this query on the next read.
 * The query is deliberately NOT widened to reach rows that are archived at
 * this moment, and it never answers "what was this session before" -- there
 * is no history here to answer that from.
 */
function sessionsSql(sessionSource = 'NULL') {
  return `
      SELECT s.session_id        AS id,
             s.status            AS status,
             s.title             AS title,
             s.error_message     AS err,
             a.terminal_outcome  AS outcome,
             s.created_at_ms     AS createdAtMs,
             s.parent_session_id AS parentSessionId,
             s.session_kind      AS sessionKind,
             s.visibility        AS visibility,
             s.archived          AS archived,
             ${sessionSource}    AS sessionSource
        FROM local_runtime_sessions s
        LEFT JOIN local_runtime_session_agent_state a
               ON a.session_id = s.session_id
       WHERE s.archived = 0
    `;
}

export const SESSIONS_SQL = sessionsSql();

/** Prepare status and source together so both come from the same SQLite read. */
export function prepareSessions(db, { startedAtMs = 0 } = {}) {
  if (!Number.isSafeInteger(startedAtMs)) throw new TypeError('startedAtMs must be an integer timestamp');
  const columns = db.prepare('SELECT name FROM pragma_table_info(?)');
  const sessionColumns = new Set(columns.all('local_runtime_sessions').map(({ name }) => name));
  const hasColumn = (table, column) => columns.all(table).some(({ name }) => name === column);
  if (!['record_json', 'extra_data_json', 'origin_cron_id'].every((name) => sessionColumns.has(name)) ||
      !hasColumn('local_runtime_v2_cron_runs', 'session_id') ||
      !hasColumn('agents', 'main_session_id')) {
    // Older schemas can still supply status, but cannot establish creation source.
    return db.prepare(SESSIONS_SQL);
  }
  const legacyCron = hasColumn('local_runtime_cron_session_history', 'session_id')
    ? 'OR s.session_id IN (SELECT session_id FROM local_runtime_cron_session_history)' : '';
  // SQLite evaluates CASE lazily. Guard JSON extraction and keep raw values out
  // of the returned rows. A checked origin of 'user' is necessary because both
  // Agent-created and scheduled conversations may also carry that origin.
  const extra = `CASE WHEN json_valid(s.extra_data_json) THEN s.extra_data_json END`;
  const record = `CASE WHEN json_valid(s.record_json) THEN s.record_json END`;
  const extraOrigin = `json_extract(${extra}, '$.origin')`;
  const recordOrigin = `json_extract(${record}, '$.origin')`;
  return db.prepare(sessionsSql(`CASE
    WHEN s.created_at_ms IS NULL OR s.created_at_ms < ${startedAtMs} THEN NULL
    WHEN s.session_kind IS NOT 'conversation' OR s.visibility IS NOT 'visible'
      OR coalesce(s.parent_session_id, '') != '' THEN NULL
    WHEN coalesce(s.origin_cron_id, '') != ''
      OR s.session_id IN (SELECT session_id FROM local_runtime_v2_cron_runs)
      ${legacyCron} THEN 'scheduled'
    WHEN s.session_id IN (SELECT main_session_id FROM agents)
      OR json_type(${extra}, '$.createdBySessionId') <> 'null'
      OR json_type(${record}, '$.createdBySessionId') <> 'null' THEN 'agent'
    WHEN (${extra}) IS NOT NULL AND (${record}) IS NOT NULL
      AND coalesce(json_extract(${extra}, '$.sessionOrigin'),
                   json_extract(${record}, '$.sessionOrigin')) = 'local-runtime'
      AND coalesce(${extraOrigin}, ${recordOrigin}) = 'user'
      AND coalesce(${recordOrigin}, 'user') = 'user' THEN 'user'
    ELSE NULL END`));
}

/**
 * Hidden side chats are branch sessions that the sidebar never draws. The ORIGIN
 * visible session is what the user sees, so this narrow query reads only the
 * columns needed to resolve a hidden side chat back to its origin. It stays out
 * of SESSIONS_SQL so the big extra_data_json column is not dragged into every
 * row of the main read.
 */
export const SIDE_CHAT_SQL = `
      SELECT session_id     AS id,
             extra_data_json AS extra,
             visibility      AS visibility,
             archived        AS archived
        FROM local_runtime_sessions
       WHERE archived = 0
         AND visibility != 'visible'
         AND extra_data_json LIKE '%sideChatOrigin%'
    `;

export class StatusDb {
  constructor(dbPath = DEFAULT_DB, { includeAborted = false, startedAtMs } = {}) {
    this.path = dbPath;
    this.includeAborted = includeAborted;
    if (!fs.existsSync(dbPath)) {
      throw new Error('找不到数据库: ' + dbPath);
    }
    // readOnly: true -> opens with SQLITE_OPEN_READONLY, safe while the app runs.
    this.db = new DatabaseSync(dbPath, { readOnly: true });
    this._stmtSessions = prepareSessions(this.db, { startedAtMs });
    this._stmtSideChat = this.db.prepare(SIDE_CHAT_SQL);
    // ---- waiting overlay: two indexed, owner-scoped lookups -------------
    // refresh() runs every 2.5s against the user's LIVE database, so both
    // statements must be narrow. Measured on the real file: together they cost
    // 2.8 ms, and the relevant indexes already ship with the app --
    // idx_local_runtime_sessions_parent_recency_v3,
    // idx_local_runtime_background_tasks_owner_status_delivery. So we never
    // scan, and we never need to add an index to a database we open readOnly.
    this._stmtChildRunning = this.db.prepare(`
      SELECT DISTINCT parent_session_id AS p
        FROM local_runtime_sessions
       WHERE parent_session_id IS NOT NULL
         AND parent_session_id != ''
         AND status = 'started'
         AND archived = 0
    `);
    this._stmtBgRunning = this.db.prepare(`
      SELECT owner_session_id AS o, kind, COUNT(*) AS n
        FROM local_runtime_background_tasks
       WHERE status = 'running'
         AND ended_at_ms IS NULL
         AND kind = 'subagent'
       GROUP BY owner_session_id, kind
    `);
    // ---- active-running channel: one count-bearing read per refresh ------
    // The aggregates return COUNTS next to their values (vrows/turns/irows)
    // so ambiguity is exposed, never resolved: a session with several
    // unfinished view rows, several distinct current_turn_ids, or several
    // unfinished (status='accepted') ingress rows is detectable, and the
    // MIN() placeholders are only trusted by refresh() when their count is
    // exactly 1. A finished turn leaves no 'accepted' ingress row and its
    // view row has processing_finished_at_ms set, so both stay NULL here.
    this._stmtActiveRunning = this.db.prepare(`
      SELECT s.session_id AS id,
             COALESCE(SUM(v_agg.vrows), 0)              AS vrows,
             COUNT(DISTINCT v_agg.current_turn_id)       AS turns,
             MAX(CASE WHEN v_agg.vrows = 1 AND v_agg.turns = 1 THEN v_agg.startedMs END) AS startedMs,
             COALESCE(SUM(i_agg.irows), 0)              AS irows,
             COUNT(DISTINCT i_agg.turn_id)              AS ingressTurns,
             MAX(CASE WHEN i_agg.irows = 1 THEN i_agg.seq END) AS seq,
             MAX(CASE WHEN i_agg.irows = 1 THEN i_agg.acceptedAtMs END) AS acceptedAtMs
        FROM local_runtime_sessions s
        LEFT JOIN (
          SELECT q.session_id,
                 q.current_turn_id,
                 COUNT(*)                      AS vrows,
                 1                             AS turns,
                 MIN(q.processing_started_at_ms) AS startedMs
            FROM local_runtime_query_view_states q
           WHERE q.processing_finished_at_ms IS NULL
           GROUP BY q.session_id, q.current_turn_id
        ) v_agg ON v_agg.session_id = s.session_id
        LEFT JOIN (
          SELECT ti.session_id,
                 ti.turn_id,
                 COUNT(*)                AS irows,
                 MIN(ti.accepted_sequence) AS seq,
                 MIN(ti.accepted_at_ms)    AS acceptedAtMs
            FROM local_runtime_turn_ingress ti
           WHERE ti.status = 'accepted'
           GROUP BY ti.session_id, ti.turn_id
        ) i_agg ON i_agg.session_id = v_agg.session_id
                 AND i_agg.turn_id = v_agg.current_turn_id
       WHERE s.status = 'started'
         AND s.archived = 0
       GROUP BY s.session_id
    `);
    this._map = new Map();
    /** Metadata rows of the last SUCCESSFUL refresh. See sessionMetadata(). */
    this._metadata = [];
    /** Active-running records of the last SUCCESSFUL refresh. See activeRunningMetadata(). */
    this._activeRunning = [];
    /** side chat id -> visible origin id for the last SUCCESSFUL refresh. */
    this._sideChatOrigins = new Map();
    this.runningSubagents = 0;
    /** id -> { subagent, bash } for every session that owns live work. */
    this.waitingDetail = new Map();
    this.refresh();
  }

  /**
   * Sessions that own something still running, keyed by id.
   *
   * The detail shape keeps a `bash` slot even though the SQL now filters to
   * kind='subagent' and therefore never fills it. Two reasons: the shape stays
   * stable for the UI and the tests, and if the user later decides a long
   * background shell SHOULD also count, it is a one-word change to the query
   * rather than a refactor of every consumer.
   *
   * Kept separate from bucketFor() on purpose: bucketFor is a pure function
   * over a single row (and is unit-tested as one), while this needs two extra
   * queries. The overlay is applied afterwards in refresh(), which is what
   * lets it reconsider rows that bucketFor() already mapped.
   */
  collectWaiting() {
    const detail = new Map();
    const bump = (id, kind) => {
      if (!id) return;
      let d = detail.get(id);
      if (!d) { d = { subagent: 0, bash: 0 }; detail.set(id, d); }
      if (kind === 'subagent') d.subagent += 1; else d.bash += 1;
    };
    for (const r of this._stmtChildRunning.all()) bump(r.p, 'subagent');
    for (const r of this._stmtBgRunning.all()) bump(r.o, r.kind);
    return detail;
  }

  /**
   * Pure predicate, exported for tests: given a waiting-detail record, is this
   * session considered to be waiting on something?
   *
   * The parent session's own status is intentionally NOT an input. A turn that
   * has already returned to idle while its sub agent keeps working is exactly
   * the situation this bucket exists to make visible.
   */
  static isWaiting(detail) {
    if (!detail) return false;
    return detail.subagent > 0 || detail.bash > 0;
  }

  /**
   * Overlay the waiting bucket onto an already-mapped session set. Pure and
   * exported so the rule can be tested without a database, without a live app,
   * and without depending on what happens to be running on the machine.
   *
   * The overlay only applies to a session that is NOT already showing a
   * higher-urgency signal. Precedence, strongest first:
   *
   *     live error  >  running  >  paused  >  waiting  >  stale error  >  done / idle
   *
   * `waiting` is a statement about a turn that has already handed control back
   * -- "nothing is happening here right now, but something I own is". None of
   * the three above it say that, so none of them may be repainted:
   *
   *   - `running`  the turn is executing; it is not waiting on anything.
   *   - `error`    a LIVE failure (status is 'error'/'failed' right now) must
   *                not be buried under a calmer colour.
   *   - `paused`   an interrupted turn is a state the user has to act on;
   *                overwriting it with "waiting" erases the call to action.
   *
   * A STALE error is different, and waiting outranks it. Measured on the live
   * database (2026-10-03): session mvs_1feaae52 ("MMX Code 远程web版") read
   * status='idle', terminal_outcome='completed', but carried a leftover
   * error_message ("BYOK provider ... upstream error: 429") from an earlier
   * failed turn, while TWO Agent Team sub agents it owned were actively
   * running (local_runtime_background_tasks rows subagent/running). bucketFor
   * painted it error via hasErrorMessage, this overlay then skipped it, and
   * the user stared at a red dot -- no yellow -- while the chat pane said
   * "等待 Agent Team 返回结果...". An error_message on an idle session is
   * history; a running child is the present, so the present wins. The same
   * staleness argument covers terminal_outcome='failed': it describes the
   * last COMPLETED run, and a new turn with live children has already moved
   * past it. Only the session's own live status ('error'/'failed') keeps the
   * red dot safe from this overlay.
   *
   * The running guard was added after measuring the live database (2026-10-02):
   * the root session `mvs_743fa8` read status='started' with 2 live sub agents,
   * so an unguarded overlay painted the user's OWN row yellow for the entire
   * time the agent was working. The root session almost always has sub agents
   * while it works, so that made "waiting" effectively a constant colour and
   * cost the green `running` state any meaning.
   *
   * Note what is NOT a condition here: the parent is NOT required to be
   * `started`. The case this bucket exists for is a turn that has already
   * returned to `idle` while its sub agent keeps working, and two such sessions
   * were measured on the live data. Requiring `started` would drop exactly the
   * rows the bucket was added to expose. "Not required to be started" and
   * "started is ignored" are different claims, and conflating them is what
   * produced the bug above.
   */
  static applyWaitingOverlay(map, detail) {
    for (const [id, d] of detail) {
      if (!StatusDb.isWaiting(d)) continue;
      const cur = map.get(id);
      // Unknown id = archived, or not in the unarchived set. Painting it would
      // be a phantom row that can never be acted on.
      if (!cur) continue;
      // Already saying something more urgent than "waiting" -- leave it alone.
      // For error, urgency is decided by the LIVE status field only: an
      // error_message / terminal_outcome on a non-error session is a stale
      // leftover that waiting must overwrite (see the block comment above).
      if (cur.bucket === BUCKET.running || cur.bucket === BUCKET.paused) continue;
      if (cur.bucket === BUCKET.error && ERROR.has(cur.status)) continue;
      cur.bucket = BUCKET.waiting;
      cur.waiting = d;
    }
    return map;
  }

  refresh() {
    const next = new Map();
    const metadata = [];
    for (const row of this._stmtSessions.all()) {
      const hasErrorMessage = !!(row.err && String(row.err).trim() && String(row.err) !== 'aborted');
      const bucket = bucketFor({
        status: row.status,
        terminalOutcome: row.outcome,
        hasErrorMessage,
        includeAborted: this.includeAborted,
      });
      next.set(row.id, {
        id: row.id,
        status: row.status,
        outcome: row.outcome,
        title: row.title,
        bucket,
      });
      // Metadata channel: columns only, no title / error / body. The values are
      // passed through untouched on purpose -- a NULL parent stays null and an
      // empty-string parent stays an empty string, because the detector is the
      // only place allowed to decide what they mean. Same for a NULL
      // visibility or a NULL session_kind: the DB layer reports, it does not
      // repair.
      //
      // `archived` rides along for the record. The query already filters
      // archived = 0, so in production it is always 0; the column is reported
      // as-is rather than being filtered again here, and the query is NOT
      // widened to cover archived rows.
      metadata.push({
        id: row.id,
        createdAtMs: row.createdAtMs,
        parentSessionId: row.parentSessionId,
        sessionKind: row.sessionKind,
        visibility: row.visibility,
        archived: row.archived,
        sessionSource: row.sessionSource ?? null,
      });
    }

    // SESSIONS_SQL excludes archived rows. Check parents after the full read
    // and count each child once, even if the join repeats it.
    const runningTasks = new Set();
    for (const { id, sessionKind, parentSessionId } of metadata) {
      if (sessionKind === 'task' && id && parentSessionId && id !== parentSessionId &&
          next.has(parentSessionId) && next.get(id).status === 'started') runningTasks.add(id);
    }

    // Hidden side chats are mapped to their visible origin; the hidden row's
    // own bucket is left untouched. Bad JSON, missing fields, self references
    // and missing/hidden origins are ignored silently.
    const metaById = new Map(metadata.map((m) => [m.id, m]));
    const sideChats = new Map();
    for (const row of this._stmtSideChat.all()) {
      if (!row || typeof row.id !== 'string' || !next.has(row.id)) continue;
      if (row.visibility === 'visible') continue;
      if (row.archived != null && row.archived !== 0) continue;
      let extra;
      try { extra = JSON.parse(row.extra); } catch { continue; }
      const originId = extra && extra.sideChatOrigin && extra.sideChatOrigin.mainSessionId;
      if (typeof originId !== 'string' || !originId || originId === row.id) continue;
      if (!next.has(originId)) continue;
      const originMeta = metaById.get(originId);
      if (!originMeta || originMeta.visibility !== 'visible') continue;
      sideChats.set(row.id, originId);
    }

    // Running side chat -> origin running, unless the origin has its own LIVE
    // error, which outranks running in the bucket precedence. Such origins are
    // recorded so no derived active record is published for a row that stays
    // in the error bucket.
    const liveErrorOrigins = new Set();
    for (const [sideId, originId] of sideChats) {
      const side = next.get(sideId);
      if (!side || side.bucket !== BUCKET.running) continue;
      const origin = next.get(originId);
      if (!origin) continue;
      if (origin.bucket === BUCKET.error && ERROR.has(origin.status)) {
        liveErrorOrigins.add(originId);
        continue;
      }
      origin.bucket = BUCKET.running;
    }

    const detail = this.collectWaiting();
    StatusDb.applyWaitingOverlay(next, detail);

    // Waiting side chat -> origin waiting through the same overlay guards, so
    // an origin already running / paused / live-error is never repainted. The
    // merged map is published only at the commit point below.
    const originWait = new Map();
    for (const [sideId, originId] of sideChats) {
      const side = next.get(sideId);
      if (!side || side.bucket !== BUCKET.waiting || !StatusDb.isWaiting(side.waiting)) continue;
      let agg = originWait.get(originId);
      if (!agg) { agg = { subagent: 0, bash: 0 }; originWait.set(originId, agg); }
      agg.subagent += side.waiting.subagent || 0;
      agg.bash += side.waiting.bash || 0;
    }
    let waitingDetail = detail;
    if (originWait.size) {
      waitingDetail = new Map(detail);
      const originDetail = new Map();
      for (const [originId, d] of originWait) {
        const own = waitingDetail.get(originId);
        const merged = own
          ? { subagent: (own.subagent || 0) + d.subagent, bash: (own.bash || 0) + d.bash }
          : d;
        waitingDetail.set(originId, merged);
        originDetail.set(originId, merged);
      }
      StatusDb.applyWaitingOverlay(next, originDetail);
    }

    // Active-running records for the started sessions, built from the
    // count-bearing query above. No field is ever back-filled from
    // createdAtMs or the sessions table's updated_at_ms: when the live turn
    // state is missing, duplicated or contradictory the record says so with
    // null fields and sortable=false.
    const active = [];
    for (const r of this._stmtActiveRunning.all()) {
      const viewUnique = r.vrows === 1 && r.turns === 1;
      const ingressUnique = r.irows === 1;
      const seqOk = Number.isInteger(r.seq) && r.seq >= 0;
      const startedOk = Number.isInteger(r.startedMs) && r.startedMs >= 0;
      const acceptedOk = Number.isInteger(r.acceptedAtMs) && r.acceptedAtMs >= 0;
      active.push({
        id: r.id,
        activeRunningSequence: ingressUnique && seqOk ? r.seq : null,
        activeRunningSinceMs: viewUnique && startedOk ? r.startedMs : null,
        sortable: viewUnique && ingressUnique && seqOk && startedOk && acceptedOk,
      });
    }
    // Active sequence collision: two ids sharing one accepted sequence
    // cannot both be sortable, so every related id is marked false instead
    // of a winner being picked.
    const seqCount = new Map();
    for (const rec of active) {
      if (!rec.sortable) continue;
      seqCount.set(rec.activeRunningSequence, (seqCount.get(rec.activeRunningSequence) || 0) + 1);
    }
    for (const rec of active) {
      if (rec.sortable && seqCount.get(rec.activeRunningSequence) > 1) rec.sortable = false;
    }

    // Derive one active-running record for each origin whose hidden side chat
    // is sortable. The hidden record stays in the array; duplicate ids are
    // avoided by merging with the origin's own record when it has one.
    const originDerived = new Map();
    for (const rec of active) {
      if (!rec.sortable) continue;
      const originId = sideChats.get(rec.id);
      if (!originId || liveErrorOrigins.has(originId)) continue;
      const since = rec.activeRunningSinceMs;
      if (typeof since !== 'number' || !Number.isFinite(since) || since < 0) continue;
      const prev = originDerived.get(originId);
      if (!prev || since > prev.activeRunningSinceMs ||
          (since === prev.activeRunningSinceMs &&
           (rec.activeRunningSequence ?? -Infinity) > (prev.activeRunningSequence ?? -Infinity))) {
        originDerived.set(originId, {
          id: originId,
          activeRunningSequence: rec.activeRunningSequence,
          activeRunningSinceMs: since,
          sortable: true,
        });
      }
    }
    let finalActive = active;
    if (originDerived.size) {
      finalActive = [];
      const mergedOrigins = new Set();
      for (const rec of active) {
        const derived = originDerived.get(rec.id);
        if (!derived) { finalActive.push(rec); continue; }
        mergedOrigins.add(rec.id);
        // Only compare records that are themselves sortable; a non-sortable
        // origin record's fields (collided seq, ambiguous view/ingress) must
        // never be promoted to sortable by the merge.
        const recOk = rec.sortable === true &&
          typeof rec.activeRunningSinceMs === 'number' &&
          Number.isFinite(rec.activeRunningSinceMs) && rec.activeRunningSinceMs >= 0;
        const recSeq = rec.activeRunningSequence ?? -Infinity;
        const derivedSeq = derived.activeRunningSequence ?? -Infinity;
        const pick = recOk && (rec.activeRunningSinceMs > derived.activeRunningSinceMs ||
          (rec.activeRunningSinceMs === derived.activeRunningSinceMs && recSeq > derivedSeq))
          ? rec : derived;
        finalActive.push({
          id: rec.id,
          activeRunningSequence: pick.activeRunningSequence,
          activeRunningSinceMs: pick.activeRunningSinceMs,
          sortable: pick.sortable === true,
        });
      }
      for (const [id, rec] of originDerived) {
        if (!mergedOrigins.has(id)) finalActive.push(rec);
      }
    }

    // One commit point: the map, the metadata and the active-running records
    // move together, so a failed read can never leave one of them a
    // generation ahead of the others.
    this._map = next;
    this._metadata = metadata;
    this._activeRunning = finalActive;
    this._sideChatOrigins = new Map(sideChats);
    this.waitingDetail = waitingDetail;
    this.runningSubagents = runningTasks.size;
    return this._map;
  }

  /**
   * Read-only metadata snapshot: one entry per row of the sessions query.
   *
   * SCOPE -- this is the metadata of the sessions that are UNARCHIVED RIGHT
   * NOW, not the full session history. `WHERE s.archived = 0` is a
   * CURRENT-STATE filter: a session that is archived at this moment is not in
   * this channel, and a session that is archived and later RESTORED comes
   * back into it on the next refresh, with its createdAtMs unchanged. The
   * archived period itself is not tracked here, and the query is never widened
   * to reach it.
   *
   * Whether such a restored row is an OLD session is NOT decided here: the
   * caller applies its own fixed creation-time cutoff. This method only
   * reports the columns.
   *
   * This is the channel that lets a brand new conversation be recognised while
   * it is still idle -- snapshot() deliberately drops idle rows, so the status
   * snapshot alone cannot tell a new session from an old one.
   *
   * Each entry carries metadata columns ONLY: id, createdAtMs,
   * parentSessionId, sessionKind, visibility, archived, sessionSource. No title, no error
   * message, no body. Nothing here is classified: a root session, a child and
   * a task all look exactly like what the database says. A missing or NULL
   * database value stays NULL -- converting it here would be guessing.
   *
   * Duplicate ids are KEPT (the SQL is the only source of truth here), so a
   * caller can see a contradiction instead of having it silently resolved.
   *
   * The returned array and every entry are fresh copies: a caller that
   * mutates them cannot reach into the database state.
   */
  sessionMetadata() {
    const src = this._metadata || [];
    return src.map((m) => ({ ...m }));
  }

  /**
   * Active-running records of the last SUCCESSFUL refresh: one per session
   * that is `started` (archived = 0) right now, shaped
   * { id, activeRunningSequence, activeRunningSinceMs, sortable }.
   *
   * No title, no error, no body, no tokens. Missing, duplicated,
   * contradictory or non-finite/negative live-turn state keeps the record
   * with null fields and sortable=false; it is never back-filled from
   * createdAtMs or the sessions table's updated_at_ms.
   *
   * Fresh copies of the records, exactly like sessionMetadata().
   */
  activeRunningMetadata() {
    const src = this._activeRunning || [];
    return src.map((r) => ({ ...r }));
  }

  /** Hidden SideChat session IDs from the last successful refresh. */
  sideChatSessionIds() {
    return Array.from(this._sideChatOrigins.keys());
  }

  /** Serialisable snapshot handed to the page. */
  snapshot() {
    const out = {};
    for (const [id, v] of this._map) {
      if (v.bucket !== BUCKET.idle) out[id] = v.bucket;
    }
    return out;
  }

  counts() {
    // Keys are derived from BUCKET, not hand-listed. A hard-coded literal was
    // how a newly added bucket used to produce `waiting: NaN` here and poison
    // daemon.mjs's startup/one-shot logs and the selftest's "buckets sum to
    // total" assertion. Deriving the shape makes the next bucket free.
    const c = {};
    for (const b of Object.values(BUCKET)) c[b] = 0;
    for (const v of this._map.values()) c[v.bucket] += 1;
    return c;
  }

  close() {
    try {
      this.db.close();
    } catch {
      /* ignore */
    }
  }
}
