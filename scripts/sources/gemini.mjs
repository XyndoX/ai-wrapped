// Gemini CLI / Antigravity CLI ("agy"): ~/.gemini/antigravity-cli/conversations/<uuid>.db, one SQLite file per conversation.
// Rows are protobuf blobs (no schema available), decoded by field number as observed on real data.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { newAgg, newMinuteMap, tick, countPrompt, scoreReply, inc, dayKey, categorize } from '../common.mjs';

export const id = 'gemini';
export const label = 'Antigravity';

// Minimal protobuf decoder: [{ f, w, v }]; v is BigInt (varint) or Buffer. Throws on malformed input.
function pb(buf) {
  const out = []; let i = 0;
  const varint = () => { let r = 0n, s = 0n; for (;;) { if (i >= buf.length) throw 0; const b = buf[i++]; r |= BigInt(b & 127) << s; if (!(b & 128)) return r; s += 7n; } };
  while (i < buf.length) {
    const k = Number(varint()), f = k >> 3, w = k & 7;
    if (!f) throw 0;
    if (w === 0) out.push({ f, w, v: varint() });
    else if (w === 1) { out.push({ f, w, v: buf.subarray(i, i + 8) }); i += 8; }
    else if (w === 5) { out.push({ f, w, v: buf.subarray(i, i + 4) }); i += 4; }
    else if (w === 2) { const l = Number(varint()); if (i + l > buf.length) throw 0; out.push({ f, w, v: buf.subarray(i, i + l) }); i += l; }
    else throw 0;
  }
  return out;
}
const D = b => { try { return b ? pb(b) : []; } catch { return []; } };
const get = (fs_, f) => fs_.find(x => x.f === f);
const sub = (fs_, f) => D(get(fs_, f)?.v);
const str = (fs_, f) => { const x = get(fs_, f); return x?.w === 2 ? x.v.toString('utf8') : ''; };
const num = (fs_, f) => Number(get(fs_, f)?.v ?? 0);
const hex = h => Buffer.from(h || '', 'hex');
const tsMs = fs_ => { const t = sub(fs_, 1); return t.length ? num(t, 1) * 1000 + Math.floor(num(t, 2) / 1e6) : 0; }; // Timestamp{seconds, nanos}

// Runs on tmp copies only: WAL databases cannot be opened with -readonly without a -shm file.
const sql = (db, q) => {
  const r = spawnSync('sqlite3', ['-json', db, q], { maxBuffer: 1 << 29 });
  if (r.status !== 0) throw new Error(String(r.stderr));
  return JSON.parse(r.stdout.toString() || '[]');
};
// Always work on a copy in tmp (the originals are WAL databases that cannot be opened read-only in place).
const copyDb = (src, dir, name) => {
  const dst = path.join(dir, name);
  for (const s of ['', '-wal', '-shm']) if (fs.existsSync(src + s)) fs.copyFileSync(src + s, dst + s);
  return dst;
};
// Claude models run through agy sometimes lack the model id: derive it from the display name ("Claude Sonnet 5.5 (High)").
const modelId = (id_, display) => id_ || display.toLowerCase().replace(/\(|\)/g, '').replace(/[ .]+/g, '-').replace(/-+$/, '') || 'agy-unknown';

export async function read({ year, home }) {
  const root = path.join(home, '.gemini', 'antigravity-cli');
  const summ = path.join(root, 'conversation_summaries.db');
  if (!fs.existsSync(summ)) return null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-'));
  try {
    // The summaries db tells which conversations have any steps; thousands can be empty probe sessions from other tools.
    const convs = sql(copyDb(summ, tmp, 's.db'), 'select conversation_id id, workspace_uris w from conversation_summaries where step_count > 0');
    const A = newAgg(), map = newMinuteMap();
    let brief = 0;
    for (const c of convs) {
      const src = path.join(root, 'conversations', c.id + '.db');
      if (!fs.existsSync(src)) continue;
      const db = copyDb(src, tmp, 'c.db');
      let project = null;
      try { const u = JSON.parse(c.w)[0]; if (u) project = path.basename(decodeURIComponent(u.replace('file://', ''))); } catch {}
      let prev = 0, activeMs = 0, start = 0, prompts = 0, first = null;
      const touch = ms => { start ||= ms; if (prev && ms > prev) activeMs += Math.min(ms - prev, 10 * 60 * 1000); prev = tick(A, map, year, ms, prev); };
      for (const r of sql(db, 'select step_type t, hex(metadata) m, hex(step_payload) p from steps order by idx')) {
        const meta = D(hex(r.m)), ms = tsMs(meta);
        if (!ms || new Date(ms).getFullYear() !== year) continue;
        if (r.t === 14) { // user input
          const text = str(sub(D(hex(r.p)), 19), 2);
          if (!text.trim()) continue;
          touch(ms); prompts++; first ||= text;
          if (/^Read the brief at /.test(text)) brief++;
          countPrompt(A, ms, text, project);
        } else if (r.t === 15) { // model turn: field 20.1 = reply text (20.3 is thinking)
          touch(ms);
          const text = str(sub(D(hex(r.p)), 20), 1);
          if (text) { A.assistantTurns++; scoreReply(A, text); }
        } else if (r.t === 132) { touch(ms); inc(A.tools, str(sub(meta, 4), 2) || 'tool'); }
      }
      if (!start) continue;
      const dk = dayKey(new Date(start));
      (A.days[dk] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0 }).sessions++;
      // Token usage per model call: gen_metadata field 1 -> { 4: usage{2 input, 3 output, 4 cacheWrite, 5 cacheRead}, 19 model id, 21 display name }
      for (const r of sql(db, 'select hex(data) d from gen_metadata')) {
        const g = sub(D(hex(r.d)), 1), u = sub(g, 4);
        if (!u.length) continue;
        const m = (A.models[modelId(str(g, 19), str(g, 21))] ||= { msgs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
        m.msgs++; m.input += num(u, 2); m.output += num(u, 3); m.cacheWrite += num(u, 4); m.cacheRead += num(u, 5);
        A.days[dk].tokens += num(u, 2) + num(u, 3) + num(u, 4) + num(u, 5);
      }
      A.sessions.push({ project, start, activeMin: Math.round(activeMs / 60000), prompts, cat: categorize(first), entry: id });
      A.files++;
    }
    const days = Object.keys(A.days).sort();
    if (!A.sessions.length) return null;
    return {
      id, label, kind: 'cli', agg: A, minuteMap: map, estimated: [],
      coverage: { first: days[0], last: days.at(-1), files: A.files, note: brief ? `${brief} of ${A.prompts} prompts look agent-written (a brief handed over by another agent)` : undefined },
    };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
