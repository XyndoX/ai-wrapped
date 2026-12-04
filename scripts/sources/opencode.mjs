// opencode CLI: ~/.local/share/opencode/opencode.db (SQLite: session, message, part).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { newAgg, newMinuteMap, tick, countPrompt, scoreReply, inc, dayKey, categorize } from '../common.mjs';

export const id = 'opencode';
export const label = 'opencode';

const q = (db, sql) => {
  const r = spawnSync('sqlite3', [...(db.startsWith(os.tmpdir()) ? [] : ['-readonly']), '-json', db, sql] /* a temp copy may need its own -shm */, { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : [];
};

export async function read({ year, home }) {
  const src = path.join(home, '.local', 'share', 'opencode', 'opencode.db');
  if (!fs.existsSync(src)) return null;
  let db = src, tmp = null;
  const y0 = new Date(year, 0, 1).getTime(), y1 = new Date(year + 1, 0, 1).getTime();
  const where = `time_created >= ${y0} AND time_created < ${y1}`;
  const load = d => ({
    total: q(d, `SELECT count(*) n FROM session WHERE ${where}`)[0].n,
    sess: q(d, `SELECT id, directory, time_created FROM session WHERE id IN (SELECT session_id FROM message WHERE ${where})`),
    // one row per message or part, in time order
    ev: q(d, `SELECT session_id s, time_created t, data FROM message WHERE ${where} UNION ALL SELECT session_id, time_created, data FROM part WHERE ${where} ORDER BY 1, 2`),
  });
  let r;
  try { r = load(db); } catch {
    // locked: copy db + wal/shm to tmp and retry
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-opencode-'));
    for (const ext of ['', '-wal', '-shm']) if (fs.existsSync(src + ext)) fs.copyFileSync(src + ext, path.join(tmp, 'opencode.db' + ext));
    db = path.join(tmp, 'opencode.db');
    try { r = load(db); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  if (!r.total) return null;

  const A = newAgg(), map = newMinuteMap();
  const by = new Map(r.sess.map(s => [s.id, { ...s, prev: 0, active: 0, prompts: 0, first: null, cwd: s.directory }]));
  const day = ms => (A.days[dayKey(new Date(ms))] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0 });
  for (const e of r.ev) {
    const S = by.get(e.s); if (!S) continue;
    let o; try { o = JSON.parse(e.data); } catch { continue; }
    const ms = e.t;
    if (S.prev && ms > S.prev) S.active += Math.min(ms - S.prev, 10 * 60000);
    S.prev = tick(A, map, year, ms, S.prev);
    if (o.role === 'assistant') {
      A.assistantTurns++; day(ms).msgs++;
      const t = o.tokens || {}, key = o.modelID ? `${o.providerID}/${o.modelID}` : 'unknown';
      const m = (A.models[key] ||= { msgs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
      m.msgs++; m.input += t.input || 0; m.output += (t.output || 0) + (t.reasoning || 0);
      m.cacheRead += t.cache?.read || 0; m.cacheWrite += t.cache?.write || 0;
      day(ms).tokens += (t.input || 0) + (t.output || 0) + (t.reasoning || 0) + (t.cache?.read || 0) + (t.cache?.write || 0);
    } else if (o.type === 'tool') inc(A.tools, o.tool || 'tool');
    else if (o.type === 'text' && o.text) { // user text parts have no `time`; assistant ones do (start/end)
      if (o.time) scoreReply(A, o.text);
      else { S.prompts++; S.first ||= o.text; countPrompt(A, ms, o.text, path.basename(S.cwd)); }
    }
  }
  for (const S of by.values()) {
    day(S.time_created).sessions++;
    A.sessions.push({ project: path.basename(S.cwd), start: S.time_created, activeMin: Math.round(S.active / 60000), prompts: S.prompts, cat: categorize(S.first), entry: id });
  }
  A.files = by.size;
  const days = Object.keys(A.days).sort();
  if (!days.length) return null;
  const empty = r.total - by.size;
  return {
    id, label, kind: 'cli', agg: A, minuteMap: map, estimated: [],
    coverage: {
      first: days[0], last: days.at(-1), files: r.total,
      note: `${r.total} session rows, ${by.size} with messages counted; ${empty} empty sessions (usually created by scripts or test runs) skipped.`,
    },
  };
}
