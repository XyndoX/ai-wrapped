# AI Wrapped

Your year with AI, told like Spotify Wrapped. One command reads the history your AI tools already keep on your computer and turns it into a story: your hours, your AI lineup, top model, most-used skills, your biggest day, the receipts, and your AI personality, with music and a share card at the end (tall for stories, or a wide 16:9 version).

Everything runs locally. Nothing is uploaded.

| | | |
|:---:|:---:|:---:|
| <img src="docs/cover.jpg" width="220" alt="Cover"> | <img src="docs/lineup.jpg" width="220" alt="Your AI lineup"> | <img src="docs/hours.jpg" width="220" alt="Hours with AI"> |
| <img src="docs/model.jpg" width="220" alt="Top model"> | <img src="docs/persona.jpg" width="220" alt="AI personality"> | <img src="docs/summary.jpg" width="220" alt="Share card"> |

*(Screenshots use sample data.)*

## Which tools it reads

| Tool | Where it looks | Notes |
|---|---|---|
| Claude Code | `~/.claude/projects`, `history.jsonl`, `stats-cache.json` | Months whose logs were cleaned up are rebuilt from the prompt history (hours are a minimum) and `/stats` token totals |
| Claude Desktop (Cowork) | `~/Library/Application Support/Claude/local-agent-mode-sessions` | macOS |
| Codex CLI | `~/.codex/sessions` | |
| Gemini / Antigravity CLI | `~/.gemini/antigravity-cli/conversations` | |
| Hermes | `~/.hermes/state.db` | |
| opencode | `~/.local/share/opencode/opencode.db` | |
| Cursor | `Cursor/User/globalStorage/state.vscdb`, `~/.cursor/ai-tracking` | chat/agent history plus Tab-completion counts |
| GitHub Copilot CLI | `~/.copilot/session-state/*/events.jsonl` | |
| VS Code Copilot Chat | `Code/User/workspaceStorage/*/chatSessions` | also VS Code Insiders, VSCodium, Windsurf |
| LM Studio | `~/.lmstudio/server-logs` | local server requests |
| claude.ai | your data export zip | `--chat <zip>` |
| ChatGPT | your data export zip | `AI_WRAPPED_CHATGPT=<zip>` |

Tools you don't have are skipped. AI tools it finds but can't read yet (Aider, Goose, Kiro, Cline, ...) are listed at the end of the scan. Databases are copied to a temp folder before reading, and login or token files are never opened.

## Install

You need Node 18+ and `sqlite3` (preinstalled on macOS).

```bash
git clone https://github.com/XyndoX/ai-wrapped ~/.claude/skills/ai-wrapped
```

Then type `/ai-wrapped` in Claude Code, or run it yourself:

```bash
node ~/.claude/skills/ai-wrapped/scripts/wrapped.mjs
```

Options: `--year 2025`, `--name Alex`, `--chat <claude.ai export zip>`, `--only claude-code,codex`, `--skip lmstudio`, `--out <folder>`, `--no-open`.
The page lands in `~/ai-wrapped/ai-wrapped-<year>.html`, next to a JSON with every number.

## Keep a full year without keeping 150 GB of logs

Claude Code deletes session logs after 30 days. Raising `cleanupPeriodDays` keeps them, but a heavy user can collect 10+ GB a month. Instead, save a few KB of stats per week:

```bash
node ~/.claude/skills/ai-wrapped/scripts/wrapped.mjs --snapshot
```

That stores every finished week of Claude Code stats in `~/.ai-wrapped/ledger/` (about 0.5 MB a year). Run it at least every 3 weeks, for example daily with cron (`crontab -e`):

```
30 12 * * * node ~/.claude/skills/ai-wrapped/scripts/wrapped.mjs --snapshot
```

The Wrapped then uses the snapshots for older weeks and the live logs for the rest.

## Adding a tool

Each tool is one file in `scripts/sources/` (see its README for the format). Readers for tools only you have go in `scripts/sources.local/`, which git ignores. Check a reader with `node scripts/probe.mjs <id>`.

## Credits

Based on [claude-wrapped](https://github.com/nateherkai/claude-wrapped) by Nate Herk (MIT): the story player, music engine and share card come from there. An unofficial fan project, not affiliated with Anthropic, OpenAI, Google or Spotify.
