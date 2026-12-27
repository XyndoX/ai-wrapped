#!/usr/bin/env node
// AI Wrapped: reads the local history of every AI tool on this Mac (scripts/sources/*.mjs) and builds a
// Wrapped-style story page. Everything stays on this computer. Based on claude-wrapped by Nate Herk (MIT).
//
//   node wrapped.mjs --snapshot [--since YYYY-MM-DD]   (daily job: saves finished weeks of Claude Code stats)
//   node wrapped.mjs [--year 2026] [--name Alex] [--chat <claude.ai export .zip or folder>] [--out <dir>] [--no-open]
//
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { newAgg, newMinuteMap, mergeAgg, dayKey } from './common.mjs';
import { execSync, spawn } from 'node:child_process';
import { scanChatExport } from './chat-export.mjs';
import { shipped } from './git.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.resolve(HERE, '..');

// ---------- args ----------
const argv = process.argv.slice(2);
const arg = (name, def) => { const i = argv.indexOf('--' + name); return i === -1 ? def : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
const YEAR = Number(arg('year', new Date().getFullYear()));
const OPEN = !argv.includes('--no-open');
const CHAT = (v => (v && v !== true ? String(v) : null))(arg('chat', null));
const OUT_DIR = path.resolve(String(arg('out', path.join(os.homedir(), 'ai-wrapped'))));
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const log = (...a) => process.stderr.write(a.join(' ') + '\n');

// ---------- --snapshot: store finished weeks of Claude Code stats, then exit (run daily) ----------
if (argv.includes('--snapshot')) {
  const { snapshot, ledgerDir } = await import('./sources/claude-code.mjs');
  const since = (v => (v && v !== true ? String(v) : null))(arg('since', null));
  const written = await snapshot({ home: os.homedir(), since });
  log(written.length ? `Saved ${written.length} week(s) to ${ledgerDir(os.homedir())}: ${written.join(', ')}` : 'No new finished weeks to save.');
  process.exit(0);
}

// ---------- read every AI tool (scripts/sources/*.mjs) ----------
const ONLY = (v => (v && v !== true ? String(v).split(',') : null))(arg('only', null));
const SKIP = new Set((v => (v && v !== true ? String(v).split(',') : []))(arg('skip', null)));
const A = newAgg();
const wall = newMinuteMap();
const sources = [];
log(`AI Wrapped ${YEAR}: reading your AI tools`);
const gitP = shipped({ year: YEAR, claudeDir: CLAUDE_DIR }).catch(() => null); // runs while the readers work
// sources.local/ is gitignored: readers for tools only you have.
const readerFiles = ['sources', 'sources.local'].flatMap(d => { try { return fs.readdirSync(path.join(HERE, d)).filter(f => f.endsWith('.mjs')).sort().map(f => path.join(HERE, d, f)); } catch { return []; } });
for (const f of readerFiles) {
  const m = await import(pathToFileURL(f).href);
  if (SKIP.has(m.id) || (ONLY && !ONLY.includes(m.id))) continue;
  const t0 = Date.now();
  let r;
  try { r = await m.read({ year: YEAR, home: os.homedir() }); } catch (e) { log(`  ${m.label}: skipped, ${e.message}`); continue; }
  if (!r || !(r.agg.prompts || r.agg.sessions.length || Object.keys(r.agg.models).length)) continue;
  for (const s of r.agg.sessions) s.source = r.id;
  mergeAgg(A, r.agg);
  for (let i = 0; i < wall.length; i++) wall[i] |= r.minuteMap[i];
  sources.push(r);
  log(`  ${r.label}: ${r.agg.sessions.length.toLocaleString()} sessions, ${r.agg.prompts.toLocaleString()} prompts (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
}
// Tools found on this computer that no reader covers yet: say so, so a Wrapped is never silently incomplete.
// shortcut: checks folder names only (macOS + Linux spots); add a row when someone writes a reader request.
const APPDIR = process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : process.env.APPDATA || path.join(os.homedir(), '.config');
const KNOWN = [['Windsurf / Codeium', '.codeium/windsurf'], ['Aider', '.aider'], ['Goose', '.local/share/goose'], ['Amp', '.local/share/amp'], ['Kiro', '.kiro'], ['Qwen Code', '.qwen'], ['Crush', '.local/share/crush'], ['Factory Droid', '.factory'], ['Ollama (no prompt log)', '.ollama/history'], ['Jan', path.join(APPDIR, 'Jan')], ['Msty', path.join(APPDIR, 'Msty')], ['ChatGPT desktop (use your data export)', path.join(APPDIR, 'com.openai.chat')], ['Cline', path.join(APPDIR, 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev')], ['Roo Code', path.join(APPDIR, 'Code', 'User', 'globalStorage', 'rooveterinaryinc.roo-cline')]];
const unread = KNOWN.filter(([, p]) => fs.existsSync(path.resolve(os.homedir(), p))).map(([n]) => n);
if (unread.length) log(`  Also found, but no reader yet: ${unread.join(', ')} (see scripts/sources/README.md to add one)`);
const totalFiles = sources.reduce((a, r) => a + (r.coverage.files || 0), 0);
const noHistory = () => { log(`\nNo AI tool history from ${YEAR} was found on this computer.`); process.exit(2); };
if (!sources.length && !CHAT) noHistory();
const cc = sources.find(r => r.id === 'claude-code');
const extraDays = cc?.coverage.backfill ? Object.keys(cc.agg.days).filter(k => k < (cc.coverage.transcriptsFrom || '9')).length : 0;
const codeDayKeys = Object.keys(A.days).filter(k => A.days[k].prompts || A.days[k].msgs).sort();

// ---------- claude.ai chat export (optional) ----------
let chat = null;
if (CHAT) {
  try {
    const t1 = Date.now();
    const r = scanChatExport(CHAT, YEAR);
    if (!r.chat.conversations) {
      // The file was read but nothing in it was usable: say why instead of building an empty chat slide.
      const sn = r.seen, yrs = Object.keys(sn.years).sort().reverse();
      if (!sn.conversations) log(`\nThe chat export has no conversations in it.`);
      else if (!sn.inYear && yrs.length) log(`\nThe chat export has ${sn.conversations.toLocaleString()} chats, but none from ${YEAR}. It has chats from ${yrs.join(', ')}. Try --year ${yrs[0]}.`);
      else {
        log(`\nThe chat export has ${sn.conversations.toLocaleString()} chats and ${sn.messages.toLocaleString()} messages, but none could be read as your prompts. The export format may have changed.`);
        log(`  chat fields: ${(sn.convKeys || []).join(', ') || 'none'}`);
        log(`  message fields: ${(sn.msgKeys || []).join(', ') || 'none'}`);
      }
      throw new Error('nothing to add from it');
    }
    mergeAgg(A, r.agg);
    for (let i = 0; i < wall.length; i++) wall[i] |= r.minuteMap[i];
    chat = r.chat;
    log(`  chat export: ${chat.conversations.toLocaleString()} chats from ${YEAR} read in ${((Date.now() - t1) / 1000).toFixed(1)}s`);
  } catch (e) {
    log(`\nCouldn't read the chat export: ${e.message}`);
    if (!totalFiles) process.exit(2);
    log('Continuing with your Claude Code history only.');
  }
}
if (!A.prompts) noHistory();

// ---------- models & value ----------
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
function prettyModel(id) {
  const s = id.replace(/^claude-/, '').replace(/-\d{8}$/, '').replace(/\[.*\]$/, '');
  let m = s.match(/^(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?:-|$)/);
  if (m) return { family: m[1], ver: Number(m[2] + '.' + (m[3] || 0)), name: `${cap(m[1])} ${m[2]}${m[3] ? '.' + m[3] : ''}` };
  m = s.match(/^(\d+)(?:-(\d))?-(opus|sonnet|haiku)/);
  if (m) return { family: m[3], ver: Number(m[1] + '.' + (m[2] || 0)), name: `${cap(m[3])} ${m[1]}${m[2] ? '.' + m[2] : ''}` };
  const bare = s.split('/').pop(); // provider/model -> model
  const words = t => t.replace(/-([a-z]+)/g, (_, w) => ' ' + cap(w)); // GPT-6.2-sol -> GPT-6.2 Sol
  if (/^(gpt|o\d|codex)/i.test(bare)) return { family: 'gpt', ver: 0, name: words(bare.replace(/^gpt-/i, 'GPT-')) };
  if (/gemini/i.test(bare)) return { family: 'gemini', ver: 0, name: words(bare.replace(/^gemini-/i, 'Gemini ')) };
  return { family: 'other', ver: 0, name: bare };
}
// USD per million tokens: [input, output, cache read]. Cache writes are billed at 1.25x input, 1-hour ones at 2x.
// shortcut: snapshots and /stats totals don't say which writes were 1-hour, so those months price at 1.25x (a minimum).
function price(family, v) {
  switch (family) {
    case 'fable': case 'mythos': return v >= 5.2 ? [8, 40, 0.2] : v >= 5.1 ? [10, 50, 0.25] : [10, 50, 1];
    case 'opus': return v >= 5.5 ? [4, 20, 0.2] : v >= 4.5 ? [5, 25, 0.5] : [15, 75, 1.5];
    case 'sonnet': return v >= 5.5 ? [2, 10, 0.1] : v >= 5 ? [2, 10, 0.2] : [3, 15, 0.3];
    case 'haiku': return v >= 5.5 ? [0.1, 0.5, 0.01] : v >= 4.5 ? [1, 5, 0.1] : v >= 3.5 ? [0.8, 4, 0.08] : [0.25, 1.25, 0.03];
    default: return null; // GPT, Gemini, open and local models: no reliable list price here, so tokens only
  }
}
// Prices one source's (or everyone's) models. Unpriced models add tokens but no dollars.
function priceModels(models) {
  const rows = {}; let usd = 0, tIn = 0, tOut = 0, tCR = 0, tCW = 0, unpriced = 0;
  for (const [id, m] of Object.entries(models || {})) {
    const pm = prettyModel(id), p = price(pm.family, pm.ver);
    const tok = m.input + m.output + m.cacheRead + m.cacheWrite;
    const cost = p ? (m.input * p[0] + m.output * p[1] + m.cacheRead * p[2] + m.cacheWrite * p[0] * 1.25 + (m.cacheWrite1h || 0) * p[0] * 0.75) / 1e6 : 0;
    if (!p) unpriced += tok;
    usd += cost; tIn += m.input; tOut += m.output; tCR += m.cacheRead; tCW += m.cacheWrite;
    const r = (rows[pm.name] ||= { name: pm.name, family: pm.family, msgs: 0, tokens: 0, output: 0, usd: 0, priced: !!p });
    r.msgs += m.msgs; r.tokens += tok; r.output += m.output; r.usd += cost;
  }
  return { rows, usd, tIn, tOut, tCR, tCW, unpriced };
}
const priced = priceModels(A.models);
let { usd } = priced;
const tokIn = priced.tIn, tokOut = priced.tOut, tokCR = priced.tCR, tokCW = priced.tCW;
// Share by tokens: months rebuilt from /stats totals have tokens but no message counts.
const totalTok = Object.values(priced.rows).reduce((a, r) => a + r.tokens, 0) || 1;
const models = Object.values(priced.rows).filter(r => r.tokens > 0 && r.name !== 'not-a-model') // a placeholder id from test runs
  .sort((a, b) => b.tokens - a.tokens)
  .map(r => ({ ...r, share: r.tokens / totalTok, usd: Math.round(r.usd) }));

// ---------- days, streaks, time ----------
const activeDayKeys = Object.keys(A.days).filter(k => A.days[k].prompts || A.days[k].msgs).sort();
let longest = 0, run = 0, prev = null, longestEnd = null;
for (const k of activeDayKeys) {
  const d = new Date(k + 'T12:00:00');
  run = prev && Math.round((d - prev) / 864e5) === 1 ? run + 1 : 1;
  if (run > longest) { longest = run; longestEnd = k; }
  prev = d;
}
const activeMinutes = A.sessions.reduce((a, s) => a + s.activeMin, 0); // Claude-time, parallel sessions add up
let wallMinutes = 0; const wallByDay = {};
const Y0 = new Date(YEAR, 0, 1).getTime();
for (let i = 0; i < wall.length; i++) if (wall[i]) { wallMinutes++; const k = dayKey(new Date(Y0 + i * 60000)); wallByDay[k] = (wallByDay[k] || 0) + 1; }
const tokenDays = activeDayKeys.length || 1; // tokens rebuilt from /stats have no day, so spread over every active day
const biggest = activeDayKeys.reduce((b, k) => (!b || A.days[k].prompts > A.days[b].prompts ? k : b), null);
const sessionsMain = A.sessions.filter(s => s.prompts > 0);
const longestSession = sessionsMain.reduce((b, s) => (!b || s.activeMin > b.activeMin ? s : b), null);
const sortedLens = sessionsMain.map(s => s.activeMin).sort((a, b) => a - b);
const medianSession = sortedLens.length ? sortedLens[Math.floor(sortedLens.length / 2)] : 0;

// ---------- projects, use cases, tools ----------
const projMap = {};
for (const s of sessionsMain) {
  const name = s.project || 'unknown';
  const p = (projMap[name] ||= { name, minutes: 0, sessions: 0, prompts: 0 });
  p.minutes += s.activeMin; p.sessions++; p.prompts += s.prompts;
}
const projects = Object.values(projMap).sort((a, b) => b.minutes - a.minutes || b.prompts - a.prompts);
const caseMap = {};
for (const s of sessionsMain) { const c = (caseMap[s.cat] ||= { name: s.cat, sessions: 0, prompts: 0 }); c.sessions++; c.prompts += s.prompts; }
const caseTotal = sessionsMain.reduce((a, s) => a + s.prompts, 0) || 1;
const useCases = Object.values(caseMap).sort((a, b) => b.prompts - a.prompts).map(c => ({ ...c, share: c.prompts / caseTotal }));
const top = (o, n = 10) => Object.entries(o || {}).sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, count]) => ({ name, count }));
const toolTotal = Object.values(A.tools || {}).reduce((a, b) => a + b, 0);
const langTotal = Object.values(A.langs || {}).reduce((a, b) => a + b, 0) || 1;
const langs = top(A.langs, 8).map(l => ({ ...l, share: l.count / langTotal }));

// ---------- percentile (estimate) ----------
// Benchmark: Anthropic's Claude Code cost docs say the average is about $13 per developer per
// active day, under $30 for 90% of users. Modeled as a log-normal with median $8.33, sigma 1.0.
function phi(z) { const t = 1 / (1 + 0.2316419 * Math.abs(z)); const d = 0.3989423 * Math.exp(-z * z / 2); const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return z > 0 ? 1 - p : p; }
const perDay = usd / tokenDays;
const topRaw = perDay > 0 ? (1 - phi((Math.log(perDay) - Math.log(8.33)) / 1.0)) * 100 : 100;
const BUCKETS = [0.01, 0.1, 0.5, 1, 2, 3, 5, 10, 15, 20, 25, 30, 40, 50];
const topPct = BUCKETS.find(b => topRaw <= b) ?? null;

// ---------- personality ----------
const T = A.tools || {};
const builds = (T.Edit || 0) + (T.Write || 0) + (T.MultiEdit || 0) + (T.NotebookEdit || 0);
const reads = (T.Read || 0) + (T.Grep || 0) + (T.Glob || 0) + (T.WebFetch || 0) + (T.WebSearch || 0) + (T.LS || 0);
const hoursTotal = A.hours.reduce((a, b) => a + b, 0) || 1;
const share = (from, to) => { let n = 0; for (let h = from; h !== to; h = (h + 1) % 24) n += A.hours[h]; return n / hoursTotal; };
const sessionsN = Math.max(1, sessionsMain.length);
const activeDaysN = Math.max(1, activeDayKeys.length);
const clamp = x => Math.max(0, Math.min(1, x));
const caseShare = name => (caseMap[name]?.prompts || 0) / caseTotal;
const traits = {
  build: builds / Math.max(1, builds + reads),
  night: share(21, 4),
  early: share(5, 10),
  delegate: clamp((A.subagentsSpawned || 0) / sessionsN / 3),
  marathon: clamp(medianSession / 90),
  polite: clamp(((A.please || 0) + (A.thanks || 0)) / Math.max(1, A.prompts) / 0.25),
  toolsmith: clamp((((T.Skill || 0) + (T.MCP || 0)) / Math.max(1, toolTotal)) / 0.08 + (A.slashPrompts || 0) / Math.max(1, A.prompts) * 2),
  shipper: clamp((A.gitCommits || 0) / activeDaysN / 3),
  research: reads / Math.max(1, builds + reads),
  variety: clamp(projects.length / 25),
  speed: clamp(sessionsN / activeDaysN / 8),
};
const ARCHETYPES = [
  { key: 'architect', name: 'The Architect', score: traits.build * 0.6 + traits.marathon * 0.4, colors: ['#FF6B35', '#FFD23F'],
    tagline: 'You came to build, and you built a lot.', desc: 'Most of your AI time went into making things: new files, big edits, whole systems. You think in blueprints and let your agents lay the bricks.' },
  { key: 'owl', name: 'The Night Owl', score: traits.night * 1.6, colors: ['#5B2EFF', '#00E5FF'],
    tagline: 'Your best ideas show up after dark.', desc: 'A big share of your prompts landed after 9 PM. While everyone else slept, you and your AIs were shipping.' },
  { key: 'lark', name: 'The Early Bird', score: traits.early * 1.4, colors: ['#FFB703', '#FF5D8F'],
    tagline: 'Coffee, then AI.', desc: 'You get your best work done before most people open their laptops. Your mornings are where the magic happens.' },
  { key: 'delegator', name: 'The Delegator', score: traits.delegate * 1.1, colors: ['#00C2A8', '#B4FF39'],
    tagline: 'Why do it alone when you can run a team?', desc: 'You spun up subagents like a manager with an unlimited hiring budget. You run AI like a team, not a chat.' },
  { key: 'shipper', name: 'The Shipper', score: traits.shipper, colors: ['#FF3D71', '#FFC93C'],
    tagline: 'If it is not committed, it did not happen.', desc: 'Your sessions end in commits. You treat AI as a teammate who has to get things out the door.' },
  { key: 'toolsmith', name: 'The Toolsmith', score: traits.toolsmith * 0.9, colors: ['#7B2FF7', '#F72585'],
    tagline: 'You built the tools that build the things.', desc: 'Skills, slash commands, and connectors run your workflow. You have turned your AI into your own custom machine.' },
  { key: 'marathoner', name: 'The Marathoner', score: traits.marathon * 0.85, colors: ['#0EAD69', '#3BCEAC'],
    tagline: 'You do not start a session. You move in.', desc: 'Your sessions run long and deep. Once you pick up a problem, you stay with it until it is done.' },
  { key: 'speedrunner', name: 'The Speedrunner', score: (1 - traits.marathon) * 0.45 + traits.speed * 0.45, colors: ['#FF006E', '#3A86FF'],
    tagline: 'In, done, next.', desc: 'Lots of short, sharp sessions. You know exactly what you want, you ask for it, and you move on.' },
  { key: 'wordsmith', name: 'The Wordsmith', score: caseShare('Writing & content') * 1.8, colors: ['#E63946', '#F1FAEE'],
    tagline: 'Your keyboard has a voice.', desc: 'Scripts, posts, emails, and outlines. AI was your writing partner more than your coding partner.' },
  { key: 'detective', name: 'The Detective', score: caseShare('Fixing bugs') * 1.8 + traits.research * 0.15, colors: ['#2EC4B6', '#CBF3F0'],
    tagline: 'No bug survives you.', desc: 'You spent the year hunting down what was broken and why. Error messages do not scare you. They tell you where to look.' },
  { key: 'explorer', name: 'The Explorer', score: traits.variety * 0.6 + traits.research * 0.3, colors: ['#FB8500', '#8ECAE6'],
    tagline: 'A new project every time you blink.', desc: 'You bounced across more projects than most people touch in a career. Curiosity is your operating system.' },
  { key: 'diplomat', name: 'The Diplomat', score: traits.polite * 0.8, colors: ['#FF8FAB', '#FFE5EC'],
    tagline: 'Manners, even with machines.', desc: 'You said please and thank you more than almost anyone. When the AI takes over, you are on the safe list.' },
];
const persona = ARCHETYPES.reduce((b, a) => (a.score > b.score ? a : b));
const runnerUp = ARCHETYPES.filter(a => a !== persona).reduce((b, a) => (a.score > b.score ? a : b));
const meanHour = A.hours.reduce((a, n, h) => a + n * h, 0) / hoursTotal;
const code = [
  traits.build >= 0.3 ? 'B' : 'R',
  (A.subagentsSpawned || 0) / sessionsN >= 0.5 ? 'D' : 'S',
  traits.night > traits.early || meanHour >= 15 ? 'O' : 'L',
  medianSession >= 20 ? 'M' : 'Q',
].join('');
const codeLegend = {
  B: ['Builder', 'You write more than you read.'], R: ['Reader', 'You explore before you touch anything.'],
  D: ['Delegator', 'You hand work to subagents.'], S: ['Solo', 'You and your AI, one on one.'],
  O: ['Owl', 'You peak late.'], L: ['Lark', 'You peak early.'],
  M: ['Marathon', 'Long, deep sessions.'], Q: ['Quick', 'Short, sharp sessions.'],
};

// ---------- name ----------
let name = arg('name', null);
if (!name || name === true) {
  try { name = execSync('git config --global user.name', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split(/\s+/)[0]; } catch {}
  if (!name) { try { name = os.userInfo().username; } catch { name = 'You'; } }
  name = cap(String(name));
}

// ---------- assemble ----------
const heat = {};
for (const k of activeDayKeys) heat[k] = A.days[k].prompts || Math.max(1, Math.round((A.days[k].msgs || 0) / 4));
const peakHour = A.hours.indexOf(Math.max(...A.hours));
const fmtHour = h => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const clockLabel = peakHour >= 21 || peakHour < 4 ? 'Night Owl' : peakHour < 10 ? 'Early Bird' : peakHour < 13 ? 'Morning Builder' : peakHour < 18 ? 'Afternoon Grinder' : 'Evening Shipper';
const firstDay = activeDayKeys[0] || null;
const yearStart = `${YEAR}-01-01`;
const codeFirstDay = codeDayKeys[0] || null;
const coverageGap = codeFirstDay ? Math.round((new Date(codeFirstDay) - new Date(yearStart)) / 864e5) : 0;

const data = {
  version: 1, year: YEAR, name, generatedAt: new Date().toISOString(),
  coverage: { firstDay, lastDay: activeDayKeys.at(-1) || null, codeFirstDay, partial: coverageGap > 20, fromHistoryDays: extraDays, files: totalFiles, chat: !!chat },
  totals: {
    sessions: sessionsMain.length + (A.extraSessions || 0), prompts: A.prompts || 0, sdkPrompts: A.entrypoints?.['sdk-cli'] || 0, replies: A.assistantTurns || 0,
    activeHours: Math.round(wallMinutes / 60), minutes: Math.round(wallMinutes), claudeHours: Math.round(activeMinutes / 60), activeDays: activeDayKeys.length, longestStreak: longest, streakEnd: longestEnd,
    tokens: tokIn + tokOut + tokCR + tokCW, input: tokIn, output: tokOut, cacheRead: tokCR, cacheWrite: tokCW,
    claudeWords: A.claudeWords || 0, promptWords: A.promptWords || 0, linesWritten: A.linesWritten || 0,
    filesTouched: A.filesTouched || 0, subagents: A.subagentsSpawned || 0, commits: A.gitCommits || 0, pushes: A.gitPushes || 0,
    webSearches: A.webSearches || 0, webFetches: A.webFetches || 0, toolCalls: toolTotal, projects: projects.length,
    versions: Object.keys(A.versions || {}).length, medianSessionMin: medianSession,
    chats: chat?.conversations || 0, codeSessions: sessionsMain.filter(s => s.entry !== 'claude.ai').length,
  },
  chat,
  sources: sources.map(r => {
    const p = priceModels(r.agg.models), topModel = Object.values(p.rows).sort((a, b) => b.tokens - a.tokens)[0];
    const days = Object.keys(r.agg.days).filter(k => r.agg.days[k].prompts || r.agg.days[k].msgs || r.agg.days[k].sessions).length;
    return {
      id: r.id, label: r.label, kind: r.kind, hours: Math.round(r.minuteMap.reduce((a, b) => a + b, 0) / 60),
      sessions: r.agg.sessions.length + (r.agg.extraSessions || 0), prompts: r.agg.prompts, days,
      tokens: Math.round(p.tIn + p.tOut + p.tCR + p.tCW), usd: Math.round(p.usd), topModel: topModel?.name || null,
      coverage: r.coverage, estimated: r.estimated || [],
    };
  }).sort((a, b) => b.hours - a.hours || b.prompts - a.prompts),
  value: { usd: Math.round(usd), perActiveDay: Math.round(perDay * 100) / 100, topPct, benchmark: 'Anthropic: about $13 per developer per active day, under $30 for 90% of users' },
  models,
  projects: projects.slice(0, 5).map(p => ({ name: p.name, hours: Math.round(p.minutes / 6) / 10, sessions: p.sessions, prompts: p.prompts })),
  skills: top(A.skills, 5), slash: top(A.slash, 5), tools: top(A.tools, 8),
  mcp: top(Object.fromEntries(Object.entries(A.mcp || {}).filter(([k]) => !/^[0-9a-f]{8}-[0-9a-f]{4}/i.test(k))), 5), agentTypes: top(A.agentTypes, 5),
  langs, useCases: useCases.slice(0, 8),
  clock: { hours: A.hours, peakHour, peakLabel: fmtHour(peakHour), label: clockLabel }, weekdays: A.weekdays,
  heat,
  biggestDay: biggest ? { date: biggest, prompts: A.days[biggest].prompts, hours: Math.round((wallByDay[biggest] || 0) / 6) / 10, claudeHours: Math.round(A.days[biggest].minutes / 6) / 10, sessions: A.days[biggest].sessions } : null,
  shipped: await gitP, // { commits, lines, repos } from git, or null
  records: { // busiest day by AI time (parallel sessions add up) and the session with the most prompts
    dayAiHours: Math.round(Math.max(0, ...activeDayKeys.map(k => A.days[k].minutes || 0)) / 60),
    sessionPrompts: sessionsMain.reduce((m, s) => Math.max(m, s.prompts), 0),
  },
  longestSession: longestSession ? { project: longestSession.project, minutes: longestSession.activeMin, date: dayKey(new Date(longestSession.start)), prompts: longestSession.prompts } : null,
  receipts: {
    absolutelyRight: A.absolutelyRight || 0, greatQuestion: A.greatQuestion || 0, please: A.please || 0, thanks: A.thanks || 0,
    sorry: A.sorry || 0, swears: A.swears || 0, pushback: A.pushback || 0, interrupts: A.interrupts || 0, allCaps: A.allCaps || 0,
    questions: A.questions || 0, wow: A.wow || 0,
  },
  firstPrompt: A.firstPrompt ? { date: dayKey(new Date(A.firstPrompt.ts)), text: A.firstPrompt.text, project: A.firstPrompt.project } : null,
  entrypoints: A.entrypoints || {},
  personality: { key: persona.key, name: persona.name, tagline: persona.tagline, desc: persona.desc, colors: persona.colors, runnerUp: runnerUp.name,
    code, legend: code.split('').map(c => ({ letter: c, word: codeLegend[c][0], line: codeLegend[c][1] })),
    traits: [
      { label: 'Builder', value: traits.build }, { label: 'Night owl', value: traits.night },
      { label: 'Delegator', value: traits.delegate }, { label: 'Marathoner', value: traits.marathon },
    ] },
};

// ---------- render ----------
fs.mkdirSync(OUT_DIR, { recursive: true });
const jsonPath = path.join(OUT_DIR, `ai-wrapped-${YEAR}.json`);
fs.writeFileSync(jsonPath, JSON.stringify(data, null, 2));
const tpl = fs.readFileSync(path.join(SKILL, 'assets', 'template.html'), 'utf8');
const html = tpl.replace('/*__WRAPPED_DATA__*/null', JSON.stringify(data).replace(/</g, '\\u003c'));
const htmlPath = path.join(OUT_DIR, `ai-wrapped-${YEAR}.html`);
fs.writeFileSync(htmlPath, html);

const t = data.totals;
log('');
log(`Done. ${t.prompts.toLocaleString()} prompts, ${t.activeHours.toLocaleString()} hours, ${t.activeDays} active days, top model ${models[0]?.name || 'n/a'}, personality ${persona.name}.`);
if (chat) log(`Claude app: ${chat.conversations.toLocaleString()} chats, ${chat.messages.toLocaleString()} messages, ${chat.artifacts} artifacts.`);
for (const r of data.sources) log(`  ${r.label.padEnd(16)} ${String(r.hours).padStart(5)} h  ${String(r.prompts).padStart(6)} prompts  ${String(r.sessions).padStart(6)} sessions  ${(r.tokens / 1e6).toFixed(0).padStart(7)}M tok${r.estimated.length ? '  (partly estimated)' : ''}`);
console.log(htmlPath);

if (OPEN) {
  try {
    if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', htmlPath], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'darwin') spawn('open', [htmlPath], { detached: true, stdio: 'ignore' }).unref();
    else spawn('xdg-open', [htmlPath], { detached: true, stdio: 'ignore' }).unref();
  } catch {}
}
