// What actually shipped: your own commits on the default branch of every repo you used Claude Code in.
// Read-only (`git log`); only the three totals leave this file, never repo names or paths.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

const git = (dir, ...args) => new Promise(r => execFile('git', ['-C', dir, ...args], { maxBuffer: 1 << 29 }, (e, out) => r(e ? null : out.trim())));
// Lines of code only: no docs, data or lock files, and nothing generated or copied in.
const CODE = /\.(tsx?|[mc]?jsx?|py|swift|kts?|java|go|rs|rb|php|cs|c|cc|cpp|h|hpp|m|mm|sql|sh|css|scss|html|vue|svelte|astro|lua|dart|r|tex|glsl|metal)$/i;
const NOISE = /(^|\/)(node_modules|vendor|dist|build|Pods)\/|\.min\./;

export async function shipped({ year, claudeDir }) {
  const dirs = new Set();
  try {
    for (const l of fs.readFileSync(path.join(claudeDir, 'history.jsonl'), 'utf8').split('\n')) try { dirs.add(JSON.parse(l).project); } catch {}
  } catch { return null; }
  const roots = new Map(); // git dir -> one folder in it, so worktrees count once
  const pool = (items, fn) => Promise.all(Array.from({ length: 6 }, async () => { while (items.length) await fn(items.pop()); }));
  await pool([...dirs].filter(d => d && fs.existsSync(d)), async d => {
    const g = await git(d, 'rev-parse', '--path-format=absolute', '--git-common-dir');
    if (g && !roots.has(g)) roots.set(g, d);
  });
  const seen = new Set(); let commits = 0, lines = 0, repos = 0;
  await pool([...roots.values()], async d => {
    const me = new Set((await Promise.all([git(d, 'config', 'user.name'), git(d, 'config', 'user.email'), git(d, 'config', '--global', 'user.name')])).filter(Boolean));
    let ref = 'HEAD';
    for (const b of ['origin/HEAD', 'main', 'master']) if (await git(d, 'rev-parse', '--verify', '-q', b)) { ref = b; break; }
    if (!me.size) return;
    const out = await git(d, 'log', ref, '--no-merges', '-F', ...[...me].map(m => `--author=${m}`), '-M100%', `--since=${year - 1}-12-25`, '--format=@%at|%ae|%an', '--numstat');
    let mine = false, any = false;
    for (const l of (out || '').split('\n')) {
      const h = /^@(\d+)\|([^|]*)\|(.*)$/.exec(l);
      if (h) {
        const key = h[1] + h[2]; // author time survives rebases and clones
        mine = new Date(h[1] * 1000).getFullYear() === year && (me.has(h[2]) || me.has(h[3])) && !seen.has(key);
        if (mine) { seen.add(key); commits++; any = true; }
      } else if (mine) {
        const [add, , file] = l.split('\t');
        if (+add > 0 && +add <= 5000 && CODE.test(file) && !NOISE.test(file)) lines += +add; // shortcut: over 5000 lines in one file is treated as data or generated
      }
    }
    if (any) repos++;
  });
  return commits ? { commits, lines, repos } : null;
}
