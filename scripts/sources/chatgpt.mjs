// ChatGPT data export: AI_WRAPPED_CHATGPT=<export .zip or unzipped folder with conversations.json>.
// Returns null when the variable is unset. Messages only (the export has no token counts).
// Limit: newer exports may shard into conversations-000.json etc.; only conversations.json is read.
import { loadChatExport } from '../chat-export.mjs';
import { newAgg, newMinuteMap, tick, countPrompt, scoreReply, dayKey, categorize } from '../common.mjs';

export const id = 'chatgpt';
export const label = 'ChatGPT';

const textOf = m => (m.content?.parts || []).filter(p => typeof p === 'string').join('\n').trim();

export async function read({ year }) {
  const input = process.env.AI_WRAPPED_CHATGPT;
  if (!input) return null;
  const { conversations } = loadChatExport(input);
  const A = newAgg(), map = newMinuteMap();
  for (const conv of Array.isArray(conversations) ? conversations : []) {
    const msgs = Object.values(conv?.mapping || {}).map(n => n?.message)
      .filter(m => m && m.create_time && !m.metadata?.is_visually_hidden_from_conversation && ['user', 'assistant'].includes(m.author?.role))
      .map(m => ({ m, ms: m.create_time * 1000 }))
      .filter(x => new Date(x.ms).getFullYear() === year).sort((a, b) => a.ms - b.ms);
    if (!msgs.length) continue;
    let prev = 0, activeMs = 0, prompts = 0, first = null;
    for (const { m, ms } of msgs) {
      const t = textOf(m);
      if (!t) continue; // tool calls, thoughts, images without text
      if (prev && ms > prev) activeMs += Math.min(ms - prev, 10 * 60 * 1000);
      prev = tick(A, map, year, ms, prev);
      if (m.author.role === 'user') { prompts++; first ||= t; countPrompt(A, ms, t, 'ChatGPT'); }
      else {
        A.assistantTurns++; scoreReply(A, t);
        const model = m.metadata?.model_slug;
        if (model) (A.models[model] ||= { msgs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }).msgs++;
      }
    }
    if (!prompts) continue;
    const start = msgs[0].ms;
    (A.days[dayKey(new Date(start))] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0 }).sessions++;
    A.sessions.push({ project: 'ChatGPT', start, activeMin: Math.round(activeMs / 60000), prompts, cat: categorize(first), entry: id });
    A.files++;
  }
  const days = Object.keys(A.days).sort();
  if (!days.length) return null;
  return { id, label, kind: 'app', agg: A, minuteMap: map, estimated: [], coverage: { first: days[0], last: days.at(-1), files: A.sessions.length, note: 'messages only, no tokens' } };
}
