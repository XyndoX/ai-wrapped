# Source readers

One file per AI tool: `scripts/sources/<id>.mjs`. `wrapped.mjs` imports every file here and merges them.

```js
export const id = 'codex';          // short, stable
export const label = 'Codex';       // shown on the page
export async function read({ year, home }) {
  // return null when the tool has no data for `year` on this machine
  return {
    id, label,
    kind: 'cli' | 'app' | 'local',  // coding agent CLI, chat app, or local model
    coverage: { first: 'YYYY-MM-DD', last: 'YYYY-MM-DD', files: 12, note: 'optional one-liner, e.g. "only Nov 8 on"' },
    agg,        // newAgg() from ../common.mjs, filled with what this tool records
    minuteMap,  // newMinuteMap(); mark active minutes via tick()/markRange(); combined hours = union over tools
    estimated: [],  // names of totals that are estimates, e.g. ['activeHours']
  };
}
```

Rules
- Read only. Open SQLite with `sqlite3 -readonly` (spawnSync, `-json`) or copy to a temp file first; never write next to the tool's data.
- Never read `auth*.json`, `credentials`, `*token*`, `.env`, keychains, or cookies.
- Use `countPrompt(A, ms, text, project)` for each human prompt, `tick(A, map, year, ms, prevMs)` for each timestamped event of a session (prompts and replies), `scoreReply(A, text)` for assistant text, `inc(A.tools, name)` for tool calls.
- Sessions: push `{ project, start, activeMin, prompts, cat: categorize(firstPrompt), entry: id }` to `agg.sessions`, plus `A.days[dk].sessions++`.
- Tokens: `agg.models[modelId] = { msgs, input, output, cacheRead, cacheWrite }` (raw model id; output includes reasoning tokens).
- Only count events whose timestamp falls in `year`.
- Don't count the same session twice across tools. If a tool just wraps Claude Code (its sessions land in ~/.claude/projects), skip those.
- Check: `node scripts/probe.mjs <id>` prints the summary; spot-check 2 numbers against the raw data.
