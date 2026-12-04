#!/usr/bin/env node
// Dev check for one source reader: node scripts/probe.mjs <id> [--year 2026]
import os from 'node:os';
const [id] = process.argv.slice(2);
const yi = process.argv.indexOf('--year');
const year = yi > 0 ? Number(process.argv[yi + 1]) : new Date().getFullYear();
const m = await import(`./sources/${id}.mjs`);
const t0 = Date.now();
const r = await m.read({ year, home: os.homedir() });
if (!r) { console.log(`${id}: no data for ${year}`); process.exit(0); }
const A = r.agg, minutes = r.minuteMap.reduce((a, b) => a + b, 0);
const tok = Object.entries(A.models).map(([k, v]) => `${k}: ${v.msgs} msgs, ${((v.input + v.output + v.cacheRead + v.cacheWrite) / 1e6).toFixed(1)}M tok`);
console.log({
  id: r.id, label: r.label, kind: r.kind, coverage: r.coverage, ms: Date.now() - t0,
  sessions: A.sessions.length, prompts: A.prompts, activeDays: Object.keys(A.days).length, hours: Math.round(minutes / 60),
  models: tok, topTools: Object.entries(A.tools).sort((a, b) => b[1] - a[1]).slice(0, 5), firstPrompt: A.firstPrompt?.text?.slice(0, 60), estimated: r.estimated,
});
