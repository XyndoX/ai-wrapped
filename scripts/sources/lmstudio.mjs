// LM Studio: ~/.lmstudio/server-logs/YYYY-MM/*.log (local API server log). Saved chats (~/.lmstudio/conversations) are read too, but are usually empty.
// Request bodies in the logs are never read; we only count "Running chat completion" lines and llama.cpp token timings
// (or, for engines that log no timings such as MLX, the token counts printed with each reply).
import fs from 'node:fs';
import path from 'node:path';
import { GAP_CAP_MS, newAgg, newMinuteMap, tick, inc, dayKey } from '../common.mjs';

export const id = 'lmstudio';
export const label = 'LM Studio';

const TS = /^\[(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)\]/;

export async function read({ year, home }) {
  const root = path.join(home, '.lmstudio', 'server-logs');
  if (!fs.existsSync(root)) return null;
  const A = newAgg(), map = newMinuteMap();
  const day = ms => (A.days[dayKey(new Date(ms))] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0 });
  let logs = 0;
  const usage = {}; // model -> { input, output } from reply logs
  for (const mdir of fs.readdirSync(root)) {
    if (!mdir.startsWith(year + '-')) continue;
    for (const f of fs.readdirSync(path.join(root, mdir)).filter(n => n.endsWith('.log'))) {
      let prev = 0, start = 0, active = 0, reqs = 0, model = 'unknown', ms = 0;
      for (const line of fs.readFileSync(path.join(root, mdir, f), 'utf8').split('\n')) {
        const t = TS.exec(line);
        if (t) ms = new Date(+t[1], +t[2] - 1, +t[3], +t[4], +t[5], +t[6]).getTime();
        const req = / Running chat completion/.test(line) && /\]\[INFO\]\[([^\]]+)\]/.exec(line);
        if (req && ms && new Date(ms).getFullYear() === year) {
          model = req[1]; start ||= ms; reqs++;
          if (prev && ms > prev) active += Math.min(ms - prev, GAP_CAP_MS);
          prev = tick(A, map, year, ms, prev);
          A.assistantTurns++; day(ms).msgs++;
          (A.models[model] ||= { msgs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }).msgs++;
          continue;
        }
        const m = A.models[model]; if (!m) continue;
        const us = /^\s+"(prompt|completion)_tokens":\s*(\d+)/.exec(line);
        if (us) (usage[model] ||= { input: 0, output: 0 })[us[1] === 'prompt' ? 'input' : 'output'] += +us[2];
        const pe = /prompt eval time =.*?\/\s+(\d+) tokens/.exec(line), ev = /\|\s+eval time =.*?\/\s+(\d+) tokens/.exec(line);
        if (pe) { m.input += +pe[1]; day(ms).tokens += +pe[1]; }
        if (ev) { m.output += +ev[1]; day(ms).tokens += +ev[1]; }
      }
      if (!reqs) continue;
      logs++; day(start).sessions++;
      A.sessions.push({ project: null, start, activeMin: Math.round(active / 60000), prompts: 0, cat: 'Everything else', entry: id });
    }
  }
  for (const [k, u] of Object.entries(usage)) if (!A.models[k].input && !A.models[k].output) Object.assign(A.models[k], u);
  A.files = logs;
  const days = Object.keys(A.days).sort();
  if (!days.length) return null;
  return {
    id, label, kind: 'local', agg: A, minuteMap: map, estimated: ['activeHours'],
    coverage: {
      first: days[0], last: days.at(-1), files: logs,
      note: `Local API server requests only (one "session" per log file), no chat history: the one saved chat is empty. Requests came from scripts and test runs, so no human prompts are counted.`,
    },
  };
}
