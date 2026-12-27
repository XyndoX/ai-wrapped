// Claude Code: full transcripts in ~/.claude/projects (only as far back as cleanupPeriodDays keeps them),
// plus the two files that survive cleanup: history.jsonl (every typed prompt, timestamped) and
// stats-cache.json (/stats daily activity and per-model token totals up to lastComputedDate).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { GAP_CAP_MS, newAgg, newMinuteMap, markRange, countPrompt, dayKey, mergeAgg } from '../common.mjs';

export const id = 'claude-code';
export const label = 'Claude Code';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const log = (...a) => process.stderr.write(a.join(' ') + '\n');
const day = (A, k) => (A.days[k] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0 });

function walk(dir, minMtime, out) {
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, minMtime, out);
    else if (e.name.endsWith('.jsonl')) { try { const st = fs.statSync(p); if (st.mtimeMs >= minMtime) out.push({ p, size: st.size }); } catch {} }
  }
  return out;
}

// Scans transcripts for events in [from, to) of `year`. A file last written before `from` can't hold such events.
async function scanTranscripts(projectsDir, year, from = 0, to = Infinity, quiet = false, skip = []) {
  const minMtime = Math.max(new Date(year, 0, 1).getTime(), from);
  const groups = [];
  for (const d of (fs.existsSync(projectsDir) ? fs.readdirSync(projectsDir, { withFileTypes: true }) : [])) {
    if (!d.isDirectory()) continue;
    const files = walk(path.join(projectsDir, d.name), minMtime, []);
    if (files.length) groups.push({ files, size: files.reduce((a, f) => a + f.size, 0) });
  }
  const total = groups.reduce((a, g) => a + g.files.length, 0);
  if (!total) return { A: newAgg(), map: newMinuteMap(), files: 0 };
  if (!quiet) log(`  Claude Code: ${total} session files (${(groups.reduce((a, g) => a + g.size, 0) / 1e9).toFixed(2)} GB)`);
  // One project folder never splits across workers (the worker dedupes messages per project).
  const n = Math.max(1, Math.min(8, (os.cpus()?.length || 2) - 1, groups.length));
  const buckets = Array.from({ length: n }, () => ({ files: [], size: 0 }));
  groups.sort((a, b) => b.size - a.size);
  for (const g of groups) { const b = buckets.reduce((m, x) => (x.size < m.size ? x : m)); b.files.push(...g.files.map(f => f.p)); b.size += g.size; }
  const map = newMinuteMap();
  const parts = await Promise.all(buckets.filter(b => b.files.length).map(b => new Promise((resolve, reject) => {
    const w = new Worker(path.join(HERE, '..', 'scan-worker.mjs'), { workerData: { files: b.files, year, from, to, skip } });
    w.on('message', m => { if (m.done) { for (let i = 0; i < map.length; i++) map[i] |= m.minuteMap[i]; resolve(m.done); } });
    w.on('error', reject);
  })));
  return { A: parts.reduce(mergeAgg, newAgg()), map, files: total };
}


// ---------- weekly snapshots ----------
// Claude Code deletes transcripts after cleanupPeriodDays (default 30). `snapshot()` (run daily via
// `wrapped.mjs --snapshot`) stores each finished week's aggregate as a few KB of gzipped JSON, so the
// year survives with the default cleanup. read() uses snapshots up to the last one and scans live after it.
export const ledgerDir = home => path.join(process.env.AI_WRAPPED_HOME || path.join(home, '.ai-wrapped'), 'ledger', 'claude-code');
const DAY = 864e5;
const monday = ms => { const d = new Date(ms); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
const addDays = (ms, n) => { const d = new Date(ms); d.setDate(d.getDate() + n); return d.getTime(); }; // DST-safe
const toRanges = map => { const r = []; for (let i = 0; i < map.length; i++) if (map[i]) { let j = i; while (j + 1 < map.length && map[j + 1]) j++; r.push([i, j - i + 1]); i = j; } return r; };

function loadLedger(home, year) {
  const dir = ledgerDir(home), out = [];
  for (const f of (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter(f => f.endsWith('.json.gz')).sort()) {
    try { const w = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, f)))); if (w.year === year) out.push(w); } catch {}
  }
  return out;
}

export async function snapshot({ home, since = null, now = Date.now() }) {
  const dir = ledgerDir(home);
  const projects = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects');
  fs.mkdirSync(dir, { recursive: true });
  // Only weeks whose transcripts are certainly still complete: started within the last 28 days (cleanup default is 30).
  let wk = monday(since ? Date.parse(since + 'T00:00:00') : addDays(now, -28));
  if (!since && wk < addDays(now, -28)) wk = addDays(wk, 7);
  const written = [];
  for (; addDays(wk, 7) <= now; wk = addDays(wk, 7)) {
    const end = addDays(wk, 7), year = new Date(wk).getFullYear();
    const name = `${dayKey(new Date(wk))}.json.gz`;
    if (fs.existsSync(path.join(dir, name))) continue;
    // A week across New Year is stored as two parts, one per year.
    for (const [from, to, y] of new Date(end - 1).getFullYear() !== year ? [[wk, new Date(year + 1, 0, 1).getTime(), year], [new Date(year + 1, 0, 1).getTime(), end, year + 1]] : [[wk, end, year]]) {
      const { A, map } = await scanTranscripts(projects, y, from, to, true);
      for (const s of A.sessions) delete s.cwd;
      const file = from === wk ? name : `${dayKey(new Date(from))}.json.gz`;
      fs.writeFileSync(path.join(dir, file), zlib.gzipSync(JSON.stringify({ v: 2, year: y, from, to, agg: A, minutes: toRanges(map) })));
      written.push(file);
    }
  }
  return written;
}

export async function read({ year, home }) {
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  // v1 snapshots lack advisor calls and 1-hour cache writes: read those weeks live while their transcripts are still complete.
  const weeks = loadLedger(home, year).filter(w => w.v >= 2 || w.from < addDays(Date.now(), -28));
  // Live scan everything the snapshots don't cover (before the first, any missed week, after the last).
  const { A, map, files } = await scanTranscripts(path.join(dir, 'projects'), year, 0, Infinity, false, weeks.map(w => [w.from, w.to]));
  for (const w of weeks) {
    mergeAgg(A, w.agg);
    for (const [i, n] of w.minutes) map.fill(1, i, i + n);
  }
  const transcriptDays = new Set(Object.keys(A.days).filter(k => A.days[k].prompts || A.days[k].msgs));
  const estimated = [];

  // history.jsonl: prompts on days without transcripts, and a lower bound on hours from the gaps between
  // consecutive prompts in the same project (capped at 10 min, so long Claude runs count as 10 min).
  let backPrompts = 0, backMinutes = 0;
  const typed = { n: 0, hours: new Array(24).fill(0), weekdays: new Array(7).fill(0) };
  try {
    const byProject = {};
    for (const l of fs.readFileSync(path.join(dir, 'history.jsonl'), 'utf8').split('\n')) {
      if (!l) continue;
      let o; try { o = JSON.parse(l); } catch { continue; }
      const d = new Date(o.timestamp);
      const t = String(o.display || '').trim();
      if (d.getFullYear() !== year || !t) continue;
      typed.n++; typed.hours[d.getHours()]++; typed.weekdays[d.getDay()]++;
      if (transcriptDays.has(dayKey(d))) continue;
      countPrompt(A, d.getTime(), t, o.project ? path.basename(o.project) : null); backPrompts++;
      (byProject[o.project || '?'] ||= []).push(d.getTime());
    }
    for (const ts of Object.values(byProject)) {
      ts.sort((a, b) => a - b);
      for (let i = 1; i < ts.length; i++) {
        const add = Math.min(ts[i] - ts[i - 1], GAP_CAP_MS);
        if (add <= 0) continue;
        day(A, dayKey(new Date(ts[i]))).minutes += add / 60000; backMinutes += add / 60000;
        markRange(map, year, ts[i] - add, ts[i]);
      }
    }
    if (backMinutes) estimated.push('activeHours');
  } catch {}

  // The clock is about the person: history.jsonl holds typed prompts only, transcripts also hold scripted (sdk-cli) ones.
  if (typed.n > (A.prompts - (A.entrypoints['sdk-cli'] || 0)) / 2) { A.hours = typed.hours; A.weekdays = typed.weekdays; }

  // stats-cache.json: sessions per day, and per-model tokens up to lastComputedDate for the months whose transcripts are gone.
  let backTokens = 0, cacheThrough = null;
  try {
    const sc = JSON.parse(fs.readFileSync(path.join(dir, 'stats-cache.json'), 'utf8'));
    for (const a of sc.dailyActivity || []) {
      if (!a.date?.startsWith(String(year)) || transcriptDays.has(a.date)) continue;
      const dd = day(A, a.date);
      if (!dd.sessions && a.sessionCount) { dd.sessions = a.sessionCount; A.extraSessions = (A.extraSessions || 0) + a.sessionCount; }
      if (!dd.msgs && a.messageCount) dd.msgs = Math.round(a.messageCount / 2);
    }
    cacheThrough = sc.lastComputedDate;
    // modelUsage is a running total; transcript tokens dated up to lastComputedDate are already inside it, so take them out.
    const tot = v => v.inputTokens + v.outputTokens + v.cacheReadInputTokens + v.cacheCreationInputTokens;
    const cacheAll = Object.values(sc.modelUsage || {}).reduce((a, v) => a + tot(v), 0);
    const overlap = Object.entries(A.days).filter(([k]) => k <= cacheThrough).reduce((a, [, d]) => a + (d.tokens || 0), 0);
    const keep = cacheAll ? Math.max(0, 1 - overlap / cacheAll) : 0; // shortcut: overlap removed evenly across models
    for (const [m, v] of Object.entries(sc.modelUsage || {})) {
      if (!tot(v)) continue;
      const r = (A.models[m] ||= { msgs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
      r.input += Math.round(v.inputTokens * keep); r.output += Math.round(v.outputTokens * keep);
      r.cacheRead += Math.round(v.cacheReadInputTokens * keep); r.cacheWrite += Math.round(v.cacheCreationInputTokens * keep);
      backTokens += Math.round(tot(v) * keep);
    }
    if (backTokens) estimated.push('tokens');
  } catch {}

  const days = Object.keys(A.days).filter(k => A.days[k].prompts || A.days[k].msgs).sort();
  if (!days.length) return null;
  const firstTranscript = [...transcriptDays].sort()[0];
  return {
    id, label, kind: 'cli', agg: A, minuteMap: map, estimated,
    coverage: {
      first: days[0], last: days.at(-1), files, snapshots: weeks.length, transcriptsFrom: firstTranscript, cacheThrough,
      backfill: { prompts: backPrompts, hours: Math.round(backMinutes / 60), tokens: Math.round(backTokens) },
      note: backPrompts ? `Full logs only from ${firstTranscript}; earlier months rebuilt from prompt history (hours are a minimum) and /stats token totals.` : undefined,
    },
  };
}
