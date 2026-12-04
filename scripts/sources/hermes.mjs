// Hermes agent CLI: ~/.hermes/state.db (sqlite). Sessions/messages/token usage all live there; sessions/request_dump_*.json are debug dumps and are ignored.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { newAgg, newMinuteMap, tick, countPrompt, scoreReply, inc, dayKey, categorize } from '../common.mjs';

export const id = 'hermes';
export const label = 'Hermes';

let onCopy = false; // the temp copy may need to create its own -shm, which -readonly forbids
const sql = (db, q) => {
  const r = spawnSync('sqlite3', [...(onCopy ? [] : ['-readonly']), '-json', db, q], { maxBuffer: 1 << 29 });
  if (r.status !== 0) throw new Error(String(r.stderr));
  return JSON.parse(r.stdout.toString() || '[]');
};

export async function read({ year, home }) {
  const src = path.join(home, '.hermes', 'state.db');
  if (!fs.existsSync(src)) return null;
  let db = src, tmp = null;
  try { sql(db, 'select 1 from sessions limit 1'); } catch { // locked: query a copy
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-'));
    db = path.join(tmp, 'state.db');
    for (const s of ['', '-wal', '-shm']) if (fs.existsSync(src + s)) fs.copyFileSync(src + s, db + s);
    onCopy = true;
  }
  try {
    const y0 = new Date(year, 0, 1).getTime() / 1000, y1 = new Date(year + 1, 0, 1).getTime() / 1000;
    // Tools that probe Hermes over ACP can create thousands of empty sessions (no messages): only sessions with messages count.
    const sessions = sql(db, `select s.id, s.source, s.cwd, s.started_at from sessions s where exists (select 1 from messages m where m.session_id = s.id) and s.started_at < ${y1}`);
    const A = newAgg(), map = newMinuteMap();
    let oneshot = 0;
    for (const s of sessions) {
      const msgs = sql(db, `select role, content, timestamp, tool_name from messages where session_id = '${s.id.replace(/'/g, "''")}' and timestamp >= ${y0} and timestamp < ${y1} order by timestamp, id`);
      if (!msgs.length) continue;
      const project = s.cwd && path.basename(s.cwd), start = msgs[0].timestamp * 1000;
      let prev = 0, activeMs = 0, prompts = 0, first = null;
      for (const m of msgs) {
        const ms = m.timestamp * 1000;
        if (prev && ms > prev) activeMs += Math.min(ms - prev, 10 * 60 * 1000);
        prev = tick(A, map, year, ms, prev);
        if (m.role === 'user' && m.content?.trim()) { prompts++; first ||= m.content; countPrompt(A, ms, m.content, project); }
        else if (m.role === 'assistant' && m.content) { A.assistantTurns++; scoreReply(A, m.content); }
        else if (m.role === 'tool') inc(A.tools, m.tool_name || 'tool');
      }
      if (s.source === 'oneshot') oneshot++;
      const dk = dayKey(new Date(start));
      (A.days[dk] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0 }).sessions++;
      A.sessions.push({ project, start, activeMin: Math.round(activeMs / 60000), prompts, cat: categorize(first), entry: s.source });
      A.files++;
      for (const u of sql(db, `select model, api_call_count n, input_tokens i, output_tokens o, cache_read_tokens cr, cache_write_tokens cw from session_model_usage where session_id = '${s.id.replace(/'/g, "''")}'`)) {
        const m = (A.models[u.model] ||= { msgs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
        m.msgs += u.n; m.input += u.i; m.output += u.o; m.cacheRead += u.cr; m.cacheWrite += u.cw;
        A.days[dk].tokens += u.i + u.o + u.cr + u.cw;
      }
    }
    const days = Object.keys(A.days).sort();
    if (!days.length) return null;
    return {
      id, label, kind: 'cli', agg: A, minuteMap: map, estimated: [],
      coverage: {
        first: days[0], last: days.at(-1), files: A.files,
        note: `${oneshot} of ${A.files} sessions were one-shot runs, mostly handed over by another agent; ${sessions.length ? 'empty probe sessions ignored' : ''}`.replace(/; $/, ''),
      },
    };
  } finally { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); }
}
