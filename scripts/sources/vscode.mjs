// VS Code Copilot Chat (+Insiders/VSCodium/Windsurf): <UserDir>/workspaceStorage/<hash>/chatSessions/*.json|jsonl and globalStorage/emptyWindowChatSessions/; jsonl = {kind:0 snapshot | 1 set | 2 splice} patches.
import fs from 'node:fs';
import path from 'node:path';
import { GAP_CAP_MS, newAgg, newMinuteMap, tick, countPrompt, scoreReply, inc, dayKey, categorize } from '../common.mjs';

export const id = 'vscode';
export const label = 'VS Code Copilot Chat';

const APPS = ['Code', 'Code - Insiders', 'VSCodium', 'Windsurf'];
const base = home => process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
  : process.platform === 'win32' ? (process.env.APPDATA || path.join(home, 'AppData', 'Roaming')) : path.join(home, '.config');
const ls = d => { try { return fs.readdirSync(d); } catch { return []; } };

// Replays jsonl patches onto the snapshot; a plain .json is the session object itself.
function load(f) {
  const raw = fs.readFileSync(f, 'utf8');
  if (!f.endsWith('.jsonl')) { try { return JSON.parse(raw); } catch { return null; } }
  let s = null;
  for (const line of raw.split('\n')) {
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.kind === 0) { s = o.v; continue; }
    if (!s || !Array.isArray(o.k)) continue;
    let t = s;
    for (const k of o.k.slice(0, -1)) { t = t?.[k]; if (t == null) break; }
    const last = o.k.at(-1);
    if (t == null) continue;
    if (o.kind === 1) t[last] = o.v;
    else if (o.kind === 2) { const a = (t[last] ||= []); if (Array.isArray(a)) a.splice(o.i ?? a.length, o.i != null ? a.length : 0, ...(o.v || [])); }
  }
  return s;
}
const flat = v => typeof v === 'string' ? v : Array.isArray(v) ? v.map(flat).join('') : v?.value != null ? flat(v.value) : v?.text != null ? flat(v.text) : '';
const folder = f => { try { return decodeURIComponent(path.basename(JSON.parse(fs.readFileSync(f, 'utf8')).folder || JSON.parse(fs.readFileSync(f, 'utf8')).workspace || '').replace(/\.code-workspace$/, '')) || null; } catch { return null; } };

export async function read({ year, home }) {
  const A = newAgg(), map = newMinuteMap(), found = [], apps = new Set();
  for (const app of APPS) {
    const u = path.join(base(home), app, 'User');
    for (const h of ls(path.join(u, 'workspaceStorage')))
      for (const n of ls(path.join(u, 'workspaceStorage', h, 'chatSessions')))
        found.push([app, path.join(u, 'workspaceStorage', h, 'chatSessions', n), folder(path.join(u, 'workspaceStorage', h, 'workspace.json'))]);
    for (const n of ls(path.join(u, 'globalStorage', 'emptyWindowChatSessions'))) found.push([app, path.join(u, 'globalStorage', 'emptyWindowChatSessions', n), null]);
  }
  for (const [app, f, project] of found) {
    if (!/\.jsonl?$/.test(f)) continue;
    const s = load(f), reqs = Array.isArray(s?.requests) ? s.requests : [];
    let prev = 0, start = 0, activeMs = 0, prompts = 0, first = null;
    for (const r of reqs) {
      const ms = Number(r?.timestamp) || 0;
      if (!ms || new Date(ms).getFullYear() !== year) continue;
      start ||= ms;
      if (prev && ms > prev) activeMs += Math.min(ms - prev, GAP_CAP_MS);
      prev = tick(A, map, year, ms, prev);
      const t = r.message?.text ?? flat(r.message?.parts);
      prompts++; first ||= t;
      countPrompt(A, ms, t, project);
      const el = r.result?.timings?.totalElapsed;
      if (el > 0) { const end = ms + el; activeMs += Math.min(el, GAP_CAP_MS); prev = tick(A, map, year, end, prev); }
      let reply = '';
      for (const p of Array.isArray(r.response) ? r.response : []) {
        if (p?.kind === 'toolInvocationSerialized' || p?.kind === 'toolInvocation') inc(A.tools, p.toolId || p.toolName || 'tool');
        else if (!p?.kind || p.kind === 'markdownContent') reply += flat(p.value ?? p.content);
      }
      if (reply) { A.assistantTurns++; scoreReply(A, reply); }
      const model = r.modelId || r.agent?.id || 'copilot-unknown', md = r.result?.metadata || {}, u = r.usage || {};
      const m = (A.models[model] ||= { msgs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
      m.msgs++;
      m.input += u.promptTokens || md.promptTokens || 0; m.output += u.completionTokens || md.outputTokens || 0;
      (A.days[dayKey(new Date(ms))] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0 }).tokens += (u.promptTokens || md.promptTokens || 0) + (u.completionTokens || md.outputTokens || 0);
    }
    if (!start) continue;
    apps.add(app);
    (A.days[dayKey(new Date(start))] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0 }).sessions++;
    A.sessions.push({ project, start, activeMin: Math.round(activeMs / 60000), prompts, cat: categorize(first), entry: id });
    A.files++;
  }
  const days = Object.keys(A.days).sort();
  if (!days.length) return null;
  return { id, label, kind: 'app', agg: A, minuteMap: map, estimated: ['activeHours'],
    coverage: { first: days[0], last: days.at(-1), files: found.length, note: [...apps].join(', ') } };
}
