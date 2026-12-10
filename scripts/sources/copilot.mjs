// GitHub Copilot CLI: ~/.copilot/session-state/<uuid>/events.jsonl (JSONL: user.message, assistant.message, tool.execution_start, session.usage_record).
import fs from 'node:fs';
import path from 'node:path';
import { newAgg, newMinuteMap, tick, countPrompt, scoreReply, inc, dayKey, categorize } from '../common.mjs';

export const id = 'copilot';
export const label = 'Copilot CLI';

export async function read({ year, home }) {
  const dir = path.join(process.env.COPILOT_HOME || path.join(home, '.copilot'), 'session-state');
  if (!fs.existsSync(dir)) return null;
  const A = newAgg(), map = newMinuteMap();
  const day = ms => (A.days[dayKey(new Date(ms))] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0 });
  let files = 0;
  for (const d of fs.readdirSync(dir)) {
    const f = path.join(dir, d, 'events.jsonl');
    if (!fs.existsSync(f)) continue;
    let project = d, prev = 0, active = 0, prompts = 0, first = null, start = 0;
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      let e; try { e = JSON.parse(line); } catch { continue; }
      const ms = Date.parse(e.timestamp || e.data?.startTime), o = e.data || {};
      if (e.type === 'session.start' && o.context?.cwd) project = path.basename(o.context.cwd);
      if (!ms || new Date(ms).getFullYear() !== year) continue;
      if (!['user.message', 'assistant.message', 'tool.execution_start', 'session.usage_record'].includes(e.type)) continue;
      if (prev && ms > prev) active += Math.min(ms - prev, 10 * 60000);
      prev = tick(A, map, year, ms, prev);
      start ||= ms;
      if (e.type === 'user.message' && o.content) { prompts++; first ||= o.content; countPrompt(A, ms, o.content, project); }
      else if (e.type === 'assistant.message') { A.assistantTurns++; day(ms).msgs++; if (o.content) scoreReply(A, o.content); }
      else if (e.type === 'tool.execution_start') inc(A.tools, o.toolName || 'tool');
      else if (e.type === 'session.usage_record' && o.usage) {
        const u = o.usage, cr = u.cacheReadTokens || 0, cw = u.cacheWriteTokens || 0;
        const m = (A.models[u.model || 'unknown'] ||= { msgs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
        // inputTokens includes cached tokens; reasoning counted on top of output
        m.msgs++; m.input += Math.max(0, (u.inputTokens || 0) - cr - cw); m.output += (u.outputTokens || 0) + (u.reasoningTokens || 0);
        m.cacheRead += cr; m.cacheWrite += cw;
        day(ms).tokens += (u.inputTokens || 0) + (u.outputTokens || 0) + (u.reasoningTokens || 0);
      }
    }
    if (!start) continue;
    files++; day(start).sessions++;
    A.sessions.push({ project, start, activeMin: Math.round(active / 60000), prompts, cat: categorize(first), entry: id });
  }
  A.files = files;
  const days = Object.keys(A.days).sort();
  if (!days.length) return null;
  return { id, label, kind: 'cli', agg: A, minuteMap: map, estimated: [], coverage: { first: days[0], last: days.at(-1), files } };
}
