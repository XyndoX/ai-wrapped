// Claude Desktop, Cowork / local-agent-mode: each session keeps its own Claude Code style transcripts in
// ~/Library/Application Support/Claude/local-agent-mode-sessions/<org>/<user>/local_<id>/.claude/projects/**/*.jsonl
// These are NOT in ~/.claude/projects, so the Claude Code reader never sees them; ids that are there are skipped anyway.
// The Desktop "Code" tab (claude-code-sessions/) only stores metadata; its transcripts live in ~/.claude/projects (not counted here).
import fs from 'node:fs';
import path from 'node:path';
import { GAP_CAP_MS, newAgg, newMinuteMap, tick, countPrompt, scoreReply, inc, dayKey, categorize } from '../common.mjs';

export const id = 'claude-desktop';
export const label = 'Cowork';

const jsonl = dir => {
  let out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out = out.concat(jsonl(p));
    else if (e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
};
const humanText = c => {
  if (typeof c === 'string') return c;
  if (!Array.isArray(c) || c.some(b => b?.type === 'tool_result')) return null;
  const t = c.filter(b => b?.type === 'text' && !b.text.trimStart().startsWith('<system-reminder>')).map(b => b.text).join('\n');
  return t || null;
};

export async function read({ year, home }) {
  const root = path.join(home, 'Library', 'Application Support', 'Claude', 'local-agent-mode-sessions');
  if (!fs.existsSync(root)) return null;
  const mainIds = new Set();
  const walk = d => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.jsonl')) mainIds.add(e.name.slice(0, -6)); } };
  walk(path.join(home, '.claude', 'projects'));

  const A = newAgg(), map = newMinuteMap(), seen = new Set();
  let overlap = 0, total = 0, scheduled = 0;
  for (const org of fs.readdirSync(root, { withFileTypes: true })) {
    if (!org.isDirectory() || org.name === 'skills-plugin') continue;
    for (const usr of fs.readdirSync(path.join(root, org.name), { withFileTypes: true })) {
      if (!usr.isDirectory()) continue;
      const base = path.join(root, org.name, usr.name);
      // session dirs: local_<id>/, a bare id dir, and agent/local_ditto_<id>/ (the persistent dispatch agent)
      const dirs = fs.readdirSync(base, { withFileTypes: true }).filter(e => e.isDirectory()).flatMap(e => e.name === 'agent'
        ? fs.readdirSync(path.join(base, 'agent'), { withFileTypes: true }).filter(x => x.isDirectory()).map(x => ({ name: path.join('agent', x.name) })) : [e]);
      for (const ent of dirs) {
        let meta = {}; try { meta = JSON.parse(fs.readFileSync(path.join(base, ent.name + '.json'), 'utf8')); } catch {}
        const folder = meta.userSelectedFolders?.[0];
        const project = folder ? path.basename(folder) : 'Cowork';
        for (const f of jsonl(path.join(base, ent.name, '.claude', 'projects'))) {
          const sub = /[\\/]subagents[\\/]/.test(f), sid = path.basename(f, '.jsonl');
          if (!sub) total++;
          if (mainIds.has(sid)) { if (!sub) overlap++; continue; }
          let prev = 0, activeMs = 0, start = 0, prompts = 0, first = null;
          for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
            if (!line) continue;
            let o; try { o = JSON.parse(line); } catch { continue; }
            if (o.type !== 'user' && o.type !== 'assistant') continue;
            const ms = Date.parse(o.timestamp);
            if (!ms || new Date(ms).getFullYear() !== year) continue;
            start ||= ms;
            if (!sub) { if (prev && ms > prev) activeMs += Math.min(ms - prev, GAP_CAP_MS); prev = tick(A, map, year, ms, prev); }
            const m = o.message || {};
            if (o.type === 'user') {
              if (sub) continue;
              const t = humanText(m.content);
              if (!t?.trim() || o.isMeta) continue;
              if (t.startsWith('<scheduled-task')) { scheduled++; first ||= t; continue; } // automated run, not a human prompt
              prompts++; first ||= t; countPrompt(A, ms, t, project);
              continue;
            }
            if (!m.model || m.model === '<synthetic>') continue;
            const key = m.id || o.uuid;
            if (seen.has(key)) continue;
            seen.add(key);
            const u = m.usage || {}, mm = (A.models[m.model] ||= { msgs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 });
            mm.msgs++; mm.input += u.input_tokens || 0; mm.output += u.output_tokens || 0;
            mm.cacheRead += u.cache_read_input_tokens || 0; mm.cacheWrite += u.cache_creation_input_tokens || 0;
            mm.cacheWrite1h += u.cache_creation?.ephemeral_1h_input_tokens || 0;
            const tok = (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
            (A.days[dayKey(new Date(ms))] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0 }).tokens += tok;
            if (sub) continue;
            A.assistantTurns++; A.days[dayKey(new Date(ms))].msgs++;
            for (const b of Array.isArray(m.content) ? m.content : []) {
              if (b.type === 'text') scoreReply(A, b.text || '');
              else if (b.type === 'tool_use') { const n = b.name || 'tool'; if (n.startsWith('mcp__')) { inc(A.mcp, n.split('__')[1]); inc(A.tools, 'MCP'); } else inc(A.tools, n); }
            }
          }
          if (sub || !start) continue;
          A.days[dayKey(new Date(start))].sessions++;
          A.sessions.push({ project, start, activeMin: Math.round(activeMs / 60000), prompts, cat: categorize(first), entry: id });
          A.files++;
        }
      }
    }
  }
  const days = Object.keys(A.days).sort();
  if (!A.sessions.length) return null;
  return {
    id, label, kind: 'app', agg: A, minuteMap: map, estimated: [],
    coverage: { first: days[0], last: days.at(-1), files: total, note: `Cowork sessions only; ${overlap} of ${total} already in ~/.claude/projects; ${scheduled} scheduled-task runs not counted as prompts` },
  };
}
