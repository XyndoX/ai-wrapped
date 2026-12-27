// Codex CLI: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl, one file per session.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { GAP_CAP_MS, newAgg, newMinuteMap, tick, countPrompt, scoreReply, inc, dayKey, categorize } from '../common.mjs';

export const id = 'codex';
export const label = 'Codex';

const files = dir => {
  let out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out = out.concat(files(p));
    else if (e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
};
const text = content => (content || []).map(c => c.text || '').filter(t => !/^\s*(<|# AGENTS\.md instructions)/.test(t)).join('\n'); // drop injected <environment_context>, AGENTS.md etc.

// Threads whose session log is gone: state_*.sqlite still has each thread's model and token total (no input/output split, no timing).
function threads(home, year) {
  const dir = path.join(home, '.codex');
  const db = fs.readdirSync(dir).filter(f => /^state_\d+\.sqlite$/.test(f)).sort((a, b) => parseInt(b.slice(6)) - parseInt(a.slice(6)))[0];
  if (!db) return [];
  const r = spawnSync('sqlite3', ['-readonly', '-json', path.join(dir, db), 'select id, model, tokens_used t, created_at c from threads where model is not null and tokens_used > 0'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0 || !r.stdout.trim()) return [];
  return JSON.parse(r.stdout).filter(x => new Date(x.c * 1000).getFullYear() === year);
}

export async function read({ year, home }) {
  const root = path.join(home, '.codex', 'sessions', String(year));
  if (!fs.existsSync(path.join(home, '.codex'))) return null;
  const A = newAgg(), map = newMinuteMap(), list = fs.existsSync(root) ? files(root) : [];
  let exec = 0;
  for (const f of list) {
    let cwd = null, model = null, prev = 0, activeMs = 0, start = 0, prompts = 0, first = null, usage = null;
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!line) continue;
      let o; try { o = JSON.parse(line); } catch { continue; }
      const ms = Date.parse(o.timestamp), p = o.payload || {};
      if (!ms || new Date(ms).getFullYear() !== year) continue;
      start ||= ms;
      if (o.type === 'session_meta') { cwd = p.cwd; if (p.originator === 'codex_exec') exec++; continue; }
      if (o.type === 'turn_context' && p.model) model = p.model;
      if (o.type === 'event_msg' && p.type === 'token_count' && p.info?.total_token_usage) usage = p.info.total_token_usage; // cumulative per session
      if (o.type !== 'response_item') continue;
      if (prev && ms > prev) activeMs += Math.min(ms - prev, GAP_CAP_MS);
      prev = tick(A, map, year, ms, prev);
      if (p.type === 'message' && p.role === 'user') {
        const t = text(p.content);
        if (!t.trim()) continue; // only injected context, no human text
        prompts++; first ||= t;
        countPrompt(A, ms, t, cwd && path.basename(cwd));
      } else if (p.type === 'message' && p.role === 'assistant') {
        A.assistantTurns++; scoreReply(A, text(p.content));
      } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
        inc(A.tools, p.name || 'tool');
      }
    }
    if (!start) continue;
    if (usage) {
      const m = (A.models[model || 'gpt-unknown'] ||= { msgs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
      const cached = usage.cached_input_tokens || 0;
      m.input += Math.max(0, (usage.input_tokens || 0) - cached); // OpenAI input_tokens includes the cached part
      m.cacheRead += cached; m.cacheWrite += usage.cache_write_input_tokens || 0;
      m.output += usage.output_tokens || 0; m.msgs += Math.max(1, prompts);
      (A.days[dayKey(new Date(start))] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0 }).tokens += usage.total_tokens || 0;
    }
    (A.days[dayKey(new Date(start))] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0 }).sessions++;
    A.sessions.push({ project: cwd ? path.basename(cwd) : null, start, activeMin: Math.round(activeMs / 60000), prompts, cat: categorize(first), entry: id });
    A.files++;
  }
  const logged = new Set(list.map(f => path.basename(f, '.jsonl').slice(-36)));
  let rebuilt = 0;
  for (const t of threads(home, year)) {
    if (logged.has(t.id)) continue;
    const m = (A.models[t.model] ||= { msgs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    m.input += t.t; // total only, mostly input
    const d = (A.days[dayKey(new Date(t.c * 1000))] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0 });
    d.tokens += t.t; d.sessions++; rebuilt++;
  }
  if (rebuilt) A.extraSessions = rebuilt;
  const days = Object.keys(A.days).sort();
  if (!days.length) return null;
  return {
    id, label, kind: 'cli', agg: A, minuteMap: map, estimated: rebuilt ? ['activeHours'] : [],
    coverage: { first: days[0], last: days.at(-1), files: list.length, note: [exec && `${exec} of ${list.length} logged sessions were started by another agent (codex exec)`, rebuilt && `${rebuilt} older sessions have a token total only (log deleted), so hours and prompts are a minimum`].filter(Boolean).join('; ') || undefined },
  };
}
