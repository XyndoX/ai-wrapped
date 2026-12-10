// Cursor IDE: User/globalStorage/state.vscdb (SQLite, cursorDiskKV: composerData:<id>, bubbleId:<composer>:<bubble> JSON; type 1=user, 2=assistant) + ~/.cursor/ai-tracking (Tab/AI-edit hashes).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { newAgg, newMinuteMap, tick, countPrompt, scoreReply, inc, dayKey, categorize } from '../common.mjs';

export const id = 'cursor';
export const label = 'Cursor';

const q = (db, sql) => {
  const r = spawnSync('sqlite3', [...(db.startsWith(os.tmpdir()) ? [] : ['-readonly']), '-json', db, sql], { encoding: 'utf8', maxBuffer: 1 << 29 });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : [];
};
// run on the live db; if it is locked, retry on a temp copy (db + wal/shm)
const query = (src, sql) => {
  try { return q(src, sql); } catch {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-cursor-'));
    try {
      for (const ext of ['', '-wal', '-shm']) if (fs.existsSync(src + ext)) fs.copyFileSync(src + ext, path.join(tmp, 'state.vscdb' + ext));
      return q(path.join(tmp, 'state.vscdb'), sql);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
};
const toMs = v => (typeof v === 'number' ? v : v ? Date.parse(v) : NaN);

export async function read({ year, home }) {
  const appData = process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Cursor')
    : process.platform === 'win32' ? path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Cursor')
    : path.join(home, '.config', 'Cursor');
  const gdb = path.join(appData, 'User', 'globalStorage', 'state.vscdb');
  const trackDb = path.join(home, '.cursor', 'ai-tracking', 'ai-code-tracking.db');
  const y0 = new Date(year, 0, 1).getTime(), y1 = new Date(year + 1, 0, 1).getTime();
  const inYear = ms => ms >= y0 && ms < y1;

  const A = newAgg(), map = newMinuteMap();
  const day = ms => (A.days[dayKey(new Date(ms))] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0 });
  let sessCount = 0;

  if (fs.existsSync(gdb)) {
    // project folder per composer: header's workspace uri, else workspaceStorage/<id>/workspace.json
    const proj = new Map();
    try {
      for (const h of query(gdb, "SELECT composerId c, workspaceId w, json_extract(value,'$.workspaceIdentifier.uri.fsPath') p FROM composerHeaders")) {
        let p = h.p;
        if (!p) try { p = decodeURIComponent(JSON.parse(fs.readFileSync(path.join(appData, 'User', 'workspaceStorage', h.w, 'workspace.json'), 'utf8')).folder.replace(/^file:\/\//, '')); } catch {}
        if (p) proj.set(h.c, path.basename(p));
      }
    } catch {}
    // only the fields we need, never the whole bubble JSON
    const rows = query(gdb, `SELECT substr(key,10,36) c, json_extract(value,'$.type') t, json_extract(value,'$.createdAt') ca,
      json_extract(value,'$.timingInfo.clientStartTime') ts, json_extract(value,'$.text') x, json_extract(value,'$.modelInfo.modelName') m,
      json_extract(value,'$.tokenCount.inputTokens') i, json_extract(value,'$.tokenCount.outputTokens') o, json_extract(value,'$.toolFormerData.name') tool
      FROM cursorDiskKV WHERE key LIKE 'bubbleId:%'`);
    const by = new Map();
    for (const r of rows) {
      const ms = [toMs(r.ca), toMs(r.ts)].find(Number.isFinite);
      if (!inYear(ms)) continue;
      (by.get(r.c) || by.set(r.c, []).get(r.c)).push({ ...r, ms });
    }
    for (const [c, ev] of by) {
      ev.sort((a, b) => a.ms - b.ms);
      const S = { prev: 0, prompts: 0, first: null, active: 0 }, project = proj.get(c) || 'Cursor';
      for (const e of ev) {
        if (S.prev && e.ms > S.prev) S.active += Math.min(e.ms - S.prev, 10 * 60000);
        S.prev = tick(A, map, year, e.ms, S.prev);
        if (e.t === 1) { if (e.x) { S.prompts++; S.first ||= e.x; countPrompt(A, e.ms, e.x, project); } }
        else if (e.t === 2) {
          if (e.x) scoreReply(A, e.x);
          if (e.tool) inc(A.tools, e.tool);
          if (e.m || e.i || e.o) { // tokens are only recorded on some bubbles
            A.assistantTurns++; day(e.ms).msgs++;
            const m = (A.models[e.m || 'unknown'] ||= { msgs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
            m.msgs++; m.input += e.i || 0; m.output += e.o || 0; day(e.ms).tokens += (e.i || 0) + (e.o || 0);
          }
        }
      }
      if (!S.prompts) continue;
      day(ev[0].ms).sessions++; sessCount++;
      A.sessions.push({ project, start: ev[0].ms, activeMin: Math.round(S.active / 60000), prompts: S.prompts, cat: categorize(S.first), entry: id });
    }
    A.files = sessCount;
  }

  // Tab completions / AI edits: one row per AI-written code hash (no prompt text)
  let hashes = 0;
  if (fs.existsSync(trackDb)) try {
    for (const h of query(trackDb, `SELECT source s, timestamp t FROM ai_code_hashes WHERE timestamp >= ${y0} AND timestamp < ${y1}`)) {
      hashes++; inc(A.tools, h.s === 'tab' ? 'Tab completion' : 'AI edit'); day(h.t).msgs++;
    }
  } catch {}

  const days = Object.keys(A.days).sort();
  if (!days.length) return null;
  return {
    id, label, kind: 'app', agg: A, minuteMap: map, estimated: [],
    coverage: { first: days[0], last: days.at(-1), files: sessCount, note: `${sessCount} chats with messages, ${hashes} Tab/AI-edit events.` },
  };
}
