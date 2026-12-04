---
name: ai-wrapped
description: Use when someone says "ai wrapped", "/ai-wrapped", "my year with AI", or wants a Spotify-Wrapped style recap of their AI tool usage (Claude Code, Claude Desktop/Cowork, Codex, Gemini/Antigravity, Hermes, opencode, LM Studio, plus claude.ai/ChatGPT exports). Builds a local story page with music and a share card. Nothing is uploaded.
argument-hint: [--year 2026] [--chat <claude.ai export zip>] [--only claude-code,codex] [--skip lmstudio]
---

# AI Wrapped

1. Check `node --version` (18+). If it's missing, tell them to install Node LTS and stop.
2. Run it (in the background if it may take a minute), passing their arguments:

   ```bash
   node "<this skill folder>/scripts/wrapped.mjs" [--chat "<claude.ai export zip>"]
   ```

   - ChatGPT export: prefix with `AI_WRAPPED_CHATGPT="<zip or folder>"`.
   - It prints a per-tool table to stderr and the page path to stdout, then opens the page.
3. Give a short teaser from `~/ai-wrapped/ai-wrapped-<year>.json` (total hours, number of tools, top model) without spoiling the personality. Tell them to turn the sound on.
4. If a source has `estimated` entries, say in one line that months whose Claude Code logs were already deleted are rebuilt, so hours there are a minimum.
5. Offer once to keep next year complete: a daily `node "<this skill folder>/scripts/wrapped.mjs" --snapshot` (cron or launchd) saves a few KB of stats per week, so the default 30-day log cleanup no longer loses anything. Set it up only if they say yes.

Privacy: the page shows the first prompt of the year and project folder names. The share card shows neither, so it's safe to post.
