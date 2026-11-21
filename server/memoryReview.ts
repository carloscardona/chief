// The nightly memory review ("dreaming"). A model reads the day's chat with Chief and proposes
// memory changes: new durable facts about the user, corrections, duplicates to drop. Nothing changes
// on its own: each proposal waits for Keep or Skip in Settings › Memory, and the check-in mentions
// them. The local model does it when it can (free, private); otherwise Claude's smallest model,
// then Codex.
import { execFile } from 'node:child_process';
import os from 'node:os';
import type { MemoryProposal, MemoryReviewRun } from '../shared/types.ts';
import { changed, chatId, readArchivedEvents, readEvents, state, uid } from './store.ts';
import { childEnv } from './providers.ts';
import { ensureLocal, isLocalLmStudio } from './lmstudio.ts';
import { localModel } from './agents.ts';
import { isLimited } from './limits.ts';
import { looksSecret } from './notebook.ts';

const DAY = 86_400_000;
/** A missed review still runs if it's at most this late (the Mac was asleep). */
const LATE_OK = 12 * 3_600_000;
/** How much of the day's chat the model reads. */
const CHAT_CHARS = 30_000;
/** Chief's replies are shortened to this: memories come mostly from what the user says. */
const REPLY_CHARS = 160;
const MAX_EACH = 5;
const TIMEOUT_MS = 180_000;
const KEEP_RUNS = 14;

const PROMPT = `You keep the long-term memory of Chief, a personal assistant. Below are the current memories (numbered) and today's conversation between the user and Chief.

Propose changes to the memory:
- add: durable facts about the user that will matter beyond today and beyond one project: preferences ("prefers aisle seats"), people ("Alex is the user's wife"), standing rules ("never book red-eyes"), accounts and memberships, how they like to work. One self-contained sentence each.
- update: a memory that today's conversation corrects or makes more precise. Give its number and the new sentence.
- remove: a memory that is wrong, outdated, or duplicates another one. Give its number.

Do NOT propose: project status, tasks, dates of one trip, what an agent did, anything already in memory, guesses, or secrets (passwords, card or account numbers, codes). If nothing qualifies, return empty lists; that is a good answer.

Reply with only JSON, no other text:
{"add":[{"text":"...","why":"..."}],"update":[{"n":1,"text":"...","why":"..."}],"remove":[{"n":2,"why":"..."}]}
"why" is a few words on what in today's conversation supports it.`;

// ---------------------------------------------------------------- the conversation to review

/** The chat after `since`: the user's messages and Chief's replies (not bots'), newest kept if long.
 *  `until` is the newest event read, where the next review starts. */
export function chatSince(since: number): { text: string; until: number } {
  // The current conversation, plus earlier ones kept in the archive (after "New conversation").
  const events = ['pm', ...state.projects.map((p) => chatId(p.id))]
    .flatMap((id) => [...readArchivedEvents(id), ...readEvents(id)])
    .filter((e) => !e.imported)
    .sort((a, b) => a.ts - b.ts)
    .filter((e) => e.ts > since && ((e.kind === 'user' && !e.from) || (e.kind === 'text' && !e.parentToolId)) && e.text?.trim());
  const line = (e: (typeof events)[number]) => {
    const text = e.text!.replace(/\s+/g, ' ').trim();
    return e.kind === 'user' ? `User: ${text}` : `Chief: ${text.length > REPLY_CHARS ? text.slice(0, REPLY_CHARS - 1) + '…' : text}`;
  };
  let out = events.map(line).join('\n');
  if (out.length > CHAT_CHARS) out = '…\n' + out.slice(out.length - CHAT_CHARS);
  return { text: out, until: events.length ? Math.max(...events.map((e) => e.ts)) : since };
}

// ---------------------------------------------------------------- asking a model

/** Swappable in tests. */
export const models = {
  async local(prompt: string): Promise<string> {
    const base = state.settings.localBaseUrl;
    const h = state.health.local;
    if (state.settings.paused?.local) throw new Error('the local model is paused');
    if (!h.installed || !(h.models?.length ?? 0)) throw new Error('no local model is available');
    let model = localModel();
    if (isLocalLmStudio(base)) model = await ensureLocal(base, model);
    const root = base.replace(/\/+$/, '').replace(/\/v1$/, '').replace('//localhost', '//127.0.0.1');
    const body = { model, messages: [{ role: 'user', content: prompt }], max_tokens: 1200, temperature: 0.2, stream: false };
    const res = await fetch(`${root}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer lm-studio' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`LM Studio answered HTTP ${res.status}`);
    const j: any = await res.json();
    return String(j?.choices?.[0]?.message?.content ?? '');
  },
  claude: (prompt: string) => cli('claude', ['-p', prompt, '--model=haiku', '--max-turns', '1', '--strict-mcp-config', '--setting-sources', '', '--tools', '']),
  codex: (prompt: string) =>
    cli('codex', ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '-C', os.tmpdir(), ...(state.settings.codexWorkerModel ? [`--model=${state.settings.codexWorkerModel}`] : []), prompt]),
};

function cli(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { timeout: TIMEOUT_MS, env: childEnv, cwd: os.tmpdir(), maxBuffer: 4_000_000 }, (err, stdout, stderr) => {
      if (err)
        reject(
          new Error(
            String(stderr || err.message)
              .split('\n')
              .filter(Boolean)
              .slice(-1)[0] || 'it failed',
          ),
        );
      else resolve(String(stdout));
    });
    child.stdin?.end();
  });
}

/** The providers to try, in order, with why any of them is skipped. */
function plan(): { name: 'local' | 'claude' | 'codex'; skip?: string }[] {
  const ready = (p: 'claude' | 'codex' | 'local') => {
    const h = state.health[p];
    if (state.settings.paused?.[p]) return 'paused';
    if (isLimited(p)) return 'out of usage for now';
    if (!h?.installed || !h.loggedIn) return 'not available';
    return '';
  };
  return (['local', 'claude', 'codex'] as const).map((name) => ({ name, skip: ready(name) || undefined }));
}

/** The JSON object in a model's reply (it may wrap it in prose, fences or <think>). */
export function parseJson(raw: string): any {
  const clean = raw.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/```(?:json)?/g, '');
  const start = clean.indexOf('{');
  const end = clean.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('no JSON in the reply');
  return JSON.parse(clean.slice(start, end + 1));
}

// ---------------------------------------------------------------- proposals

const one = (s: unknown) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();
/** For spotting the same fact said twice: no "the user", case or punctuation. */
const gist = (s: string) =>
  s
    .toLowerCase()
    .replace(/\b(the user'?s?|user'?s?)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** The model's answer as proposals the user can keep or skip: checked, deduplicated and capped. */
export function toProposals(j: any, memory: string[], by: string, now = Date.now()): MemoryProposal[] {
  const out: MemoryProposal[] = [];
  const have = new Set(memory.map((m) => m.toLowerCase()));
  const waiting = new Set(state.memoryProposals.map((p) => `${p.kind}|${(p.text ?? p.old ?? '').toLowerCase()}`));
  const ok = (text: string) => text.length >= 8 && text.length <= 300 && !looksSecret(text);
  const at = (n: unknown) => {
    const i = Number(n) - 1;
    return Number.isInteger(i) && i >= 0 && i < memory.length ? memory[i] : undefined;
  };
  for (const a of (Array.isArray(j?.add) ? j.add : []).slice(0, MAX_EACH)) {
    const text = one(a?.text);
    if (!ok(text) || have.has(text.toLowerCase()) || waiting.has(`add|${text.toLowerCase()}`)) continue;
    out.push({ id: uid('mp'), kind: 'add', text, why: one(a?.why).slice(0, 200), at: now, by });
  }
  for (const u of (Array.isArray(j?.update) ? j.update : []).slice(0, MAX_EACH)) {
    const old = at(u?.n);
    const text = one(u?.text);
    if (!old || !ok(text) || text.toLowerCase() === old.toLowerCase() || waiting.has(`update|${text.toLowerCase()}`)) continue;
    out.push({ id: uid('mp'), kind: 'update', old, text, why: one(u?.why).slice(0, 200), at: now, by });
  }
  for (const r of (Array.isArray(j?.remove) ? j.remove : []).slice(0, MAX_EACH)) {
    const old = at(r?.n);
    if (!old || waiting.has(`remove|${old.toLowerCase()}`)) continue;
    out.push({ id: uid('mp'), kind: 'remove', old, why: one(r?.why).slice(0, 200), at: now, by });
  }
  // A new memory that says the same as a proposed update is the update said twice: keep the update.
  const updated = new Set(out.filter((p) => p.kind === 'update').map((p) => gist(p.text!)));
  return out.filter((p) => !(p.kind === 'add' && updated.has(gist(p.text!))));
}

/** Keep or skip one proposal. */
export function decideProposal(id: string, keep: boolean) {
  const p = state.memoryProposals.find((x) => x.id === id);
  if (!p) throw new Error('That suggestion is gone (already kept or skipped).');
  state.memoryProposals = state.memoryProposals.filter((x) => x.id !== id);
  if (keep) {
    const i = p.old ? state.memory.findIndex((m) => m === p.old) : -1;
    if (p.kind === 'add') state.memory.push(p.text!);
    else if (i < 0) throw new Error('That memory was already changed or removed, so this suggestion no longer applies.');
    else if (p.kind === 'update') state.memory[i] = p.text!;
    else state.memory.splice(i, 1);
  }
  changed();
}

// ---------------------------------------------------------------- running it

let running = false;
const lastRun = () => state.memoryReviews.at(-1)?.at ?? 0;

/** Review the chat since the last review. Tries the local model first, then the others. */
export async function runMemoryReview(now = Date.now(), lookBackDays = 0): Promise<MemoryReviewRun> {
  if (running) throw new Error('A memory review is already running.');
  running = true;
  const run: MemoryReviewRun = { at: now, proposals: 0, skipped: [] };
  try {
    // After what the last successful review read (a failed one didn't count, so its stretch is read again).
    // The first review looks back a week, so what was said before it isn't missed; "look back" does
    // the same on demand.
    const done = state.memoryReviews.filter((r) => r.by).at(-1);
    const since = lookBackDays > 0 ? now - lookBackDays * DAY : done ? (done.until ?? done.at) : now - 7 * DAY;
    const { text: chat, until } = chatSince(since);
    run.until = until;
    if (!chat.trim()) {
      run.error = lookBackDays > 0 ? `No conversation in the last ${lookBackDays} days` : 'No new conversation since the last review';
      return run;
    }
    const memory = [...state.memory];
    const prompt = `${PROMPT}\n\nCurrent memories:\n${memory.length ? memory.map((m, i) => `${i + 1}. ${m}`).join('\n') : '(none yet)'}\n\nToday's conversation:\n${chat}`;
    for (const step of plan()) {
      if (step.skip) {
        run.skipped!.push(`${step.name}: ${step.skip}`);
        continue;
      }
      try {
        const j = parseJson(await models[step.name](prompt));
        const props = toProposals(j, memory, step.name, now);
        state.memoryProposals = [...state.memoryProposals, ...props].slice(-40);
        run.by = step.name;
        run.proposals = props.length;
        return run;
      } catch (e: any) {
        run.skipped!.push(`${step.name}: ${String(e?.message ?? e).slice(0, 160)}`);
      }
    }
    run.error = 'No model could do the review';
    return run;
  } finally {
    running = false;
    if (!run.skipped?.length) delete run.skipped;
    state.memoryReviews = [...state.memoryReviews, run].slice(-KEEP_RUNS);
    console.log(`[chief] memory review: ${run.error ?? `${run.proposals} suggestion${run.proposals === 1 ? '' : 's'} by ${run.by}`}${run.skipped ? ` (skipped ${run.skipped.join('; ')})` : ''}`);
    changed();
  }
}

const todayAt = (hhmm: string, now: number) => {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  return d.getTime();
};

/** Once a day at the set time (or later that morning if the Mac was asleep). */
export function startMemoryReview() {
  const tick = () => {
    const r = state.settings.memoryReview;
    if (!r?.on || running) return;
    const now = Date.now();
    const at = todayAt(r.at, now);
    if (now < at || now - at > LATE_OK || lastRun() >= at) return;
    runMemoryReview(now).catch((e) => console.log(`[chief] memory review failed: ${e?.message ?? e}`));
  };
  setInterval(tick, 60_000).unref();
  setTimeout(tick, 20_000).unref();
}
