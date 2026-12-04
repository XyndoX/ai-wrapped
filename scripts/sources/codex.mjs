// Codex CLI: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl, one file per session.
import fs from 'node:fs';
import path from 'node:path';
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
const text = content => (content || []).map(c => c.text || '').filter(t => !t.trimStart().startsWith('<')).join('\n'); // drop injected <environment_context> etc.

export async function read({ year, home }) {
  const root = path.join(home, '.codex', 'sessions', String(year));
  if (!fs.existsSync(root)) return null;
  const A = newAgg(), map = newMinuteMap(), list = files(root);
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
  const days = Object.keys(A.days).sort();
  if (!days.length) return null;
  return {
    id, label, kind: 'cli', agg: A, minuteMap: map, estimated: [],
    coverage: { first: days[0], last: days.at(-1), files: list.length, note: exec ? `${exec} of ${list.length} sessions were started by another agent (codex exec)` : undefined },
  };
}
