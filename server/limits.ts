// Subscription usage limits. When Claude or Codex says its limit is used up, Chief remembers until
// when, moves work to another provider if that's allowed (Settings › AI accounts), and otherwise holds
// it and starts it again once the limit resets.
import { claudeOnlyGrants } from './connectorHub.ts';
import type { Agent, Provider, ProviderLimit, RealProvider } from '../shared/types.ts';
import { changed, state } from './store.ts';
import { enabledModels } from '../shared/models.ts';
import { nearLimit, nearlyUsed } from './usage.ts';
import { HOSTED_IDS, isHostedId } from '../shared/hosted.ts';

export const PROVIDER_NAME: Record<Provider, string> = { claude: 'Claude', codex: 'Codex', local: 'the local model', openrouter: 'OpenRouter', stav: 'Stav', opencode: 'OpenCode', mock: 'Mock' };

/** What Claude Code and Codex say when the subscription's limit is used up. Not context limits,
 *  not Chief's own budget: those don't go away by waiting or switching. */
const LIMIT_RE =
  /\b(?:hit|reached) your (?:[\w-]+ )?(?:usage |session |weekly |daily |monthly )?limit\b|\busage limit (?:reached|hit)\b|\bout of (?:usage )?credits\b|\bworkspace credit limit\b|\b(?:usage_limit_reached|rate_limit_reached|rate_limit_exceeded)\b|\busage limit\b.*\b(?:resets?|try again)\b/i;

export const isLimitText = (text: string) => LIMIT_RE.test(text);

/** When a limit message says it resets: "resets 12:30am (America/New_York)", "resets Nov 20, 3pm",
 *  "Try again at 3:05 PM", "try again in 2 hours 5 minutes". Times are read as this Mac's local time. */
export function parseReset(text: string, now = Date.now()): number | undefined {
  // Older Claude Code: "Claude AI usage limit reached|1794288600"
  const epoch = /limit reached\|(\d{10})\b/i.exec(text);
  if (epoch) return Number(epoch[1]) * 1000;
  const dur = /\b(?:try again|resets?)\s+in\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b[\s,]*(?:and\s+)?)+)/i.exec(text);
  if (dur) {
    let ms = 0;
    for (const [, n, u] of dur[1].matchAll(/(\d+)\s*([a-z]+)/gi)) {
      const k = u.toLowerCase()[0];
      ms += Number(n) * (k === 'd' ? 86_400_000 : k === 'h' ? 3_600_000 : k === 'm' ? 60_000 : 1000);
    }
    if (ms > 0) return now + ms;
  }
  const at =
    /\b(?:resets?|try again at|available again at)\s+(?:on\s+)?(?:at\s+)?(?:([A-Z][a-z]{2,8})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(?:\d{4},?\s*)?(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?/i.exec(
      text,
    );
  if (!at) return undefined;
  const [, mon, day, h, m, ap] = at;
  let hour = Number(h) % 12;
  if (ap.toLowerCase() === 'p') hour += 12;
  const d = new Date(now);
  if (mon) {
    const mi = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(mon.slice(0, 3).toLowerCase());
    if (mi < 0) return undefined;
    d.setMonth(mi, Number(day));
  }
  d.setHours(hour, Number(m ?? 0), 0, 0);
  // A bare time means the next time the clock shows it; a date that's already past means next year.
  if (d.getTime() <= now) mon ? d.setFullYear(d.getFullYear() + 1) : d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** With no reset time given, try again after this long. */
const UNKNOWN_RESET_MS = 60 * 60_000;

const real = (p: Provider): p is RealProvider => p === 'claude' || p === 'codex' || p === 'local' || p === 'opencode' || isHostedId(p);

export function limitFor(p: Provider): ProviderLimit | undefined {
  if (!real(p)) return undefined;
  const l = state.limits[p];
  return l && l.until > Date.now() ? l : undefined;
}
/** Paused by the user in Settings: no new work goes to it until they unpause it. */
export const isPaused = (p: Provider) => real(p) && !!state.settings.paused?.[p];
/** Can't take work now: paused, or its usage limit is used up. */
export const isLimited = (p: Provider) => isPaused(p) || !!limitFor(p);
/** When held work for this provider will go again. */
export const resumesWhen = (p: Provider) => (isPaused(p) ? 'when you unpause it' : 'when the limit resets');

export function markLimited(p: Provider, info: { resetsAt?: number; kind?: string; text: string }) {
  if (!real(p)) return;
  const now = Date.now();
  const until = info.resetsAt && info.resetsAt > now ? info.resetsAt : (parseReset(info.text, now) ?? now + UNKNOWN_RESET_MS);
  const message = info.text.replace(/\s+/g, ' ').trim().slice(0, 240);
  state.limits[p] = {
    until,
    since: state.limits[p]?.until && state.limits[p]!.until > now ? state.limits[p]!.since : now,
    message,
    kind: info.kind,
    known: !!(info.resetsAt || parseReset(info.text, now)),
  };
  changed();
  arm();
}

/** It worked, or the user says try again: forget the limit. */
export function clearLimit(p: Provider) {
  if (!real(p) || !state.limits[p]) return;
  delete state.limits[p];
  changed();
  arm();
}

export const fmtTime = (t: number) => {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(':00', '').replace(' ', '').toLowerCase();
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
};

const kindName = (l: ProviderLimit) => (l.kind === 'five_hour' ? '5-hour limit' : l.kind?.startsWith('seven_day') ? 'weekly limit' : 'usage limit');

/** "Claude's 5-hour limit is used up (resets 12:30am)". */
export function usedUp(p: Provider) {
  if (isPaused(p)) return `${PROVIDER_NAME[p][0].toUpperCase()}${PROVIDER_NAME[p].slice(1)} is paused in Settings`;
  const l = limitFor(p);
  if (!l) {
    // Not out yet, only past the reserve: work moved early.
    const n = nearLimit(p);
    return n ? nearlyUsed(p, n) : `${PROVIDER_NAME[p]}'s usage limit is used up`;
  }
  return `${PROVIDER_NAME[p]}'s ${kindName(l)} is used up (${l.known ? 'resets' : 'Chief tries again at'} ${fmtTime(l.until)})`;
}

/** "Waiting for Claude's 5-hour limit to reset at 12:30am". */
export function waitingFor(p: Provider) {
  if (isPaused(p)) return `Waiting: ${PROVIDER_NAME[p]} is paused in Settings`;
  const l = limitFor(p);
  if (!l) return 'Waiting for a free slot';
  return l.known ? `Waiting for ${PROVIDER_NAME[p]}'s ${kindName(l)} to reset at ${fmtTime(l.until)}` : `Waiting for ${PROVIDER_NAME[p]}'s usage limit; trying again at ${fmtTime(l.until)}`;
}

/** Where work goes while `from` is out. Null means wait for the reset. `early`: `from` isn't out
 *  yet, only nearly full, so only a provider that isn't nearly full itself will do. */
export function fallbackFor(agent: Agent, from: Provider = agent.provider, early = false): RealProvider | null {
  const s = state.settings;
  // A pause is on purpose and doesn't end by itself, so work moves even when fallback is set to wait.
  if ((s.fallback === 'off' && !isPaused(from)) || !real(from)) return null;
  // Connectors only on claude.ai, and n8n building, exist only in Claude agents: that work waits for
  // Claude. Connectors Chief calls itself go with the agent to any provider.
  if (agent.role === 'worker' && (claudeOnlyGrants(agent.access).length || agent.n8n)) return null;
  // Chief itself must always have somewhere to run. Agents the user put on the local model or a
  // hosted provider wait rather than move to Claude or Codex, whose usage the user may be saving.
  // A hosted provider spends credit, so a usage limit never moves work there. A pause does, as the
  // last choice: the user stopped the others on purpose and left a hosted one on.
  const order: RealProvider[] =
    from === 'claude' ? ['codex', 'local'] : from === 'codex' ? ['claude', 'local'] : agent.role === 'pm' ? (isHostedId(from) ? ['claude', 'codex', 'local'] : ['claude', 'codex']) : [];
  if (isPaused(from) && !isHostedId(from) && order.length) order.push(...HOSTED_IDS);
  for (const p of order) {
    // The local model takes over from Claude or Codex only if fallback allows it, or if the user
    // paused that one themselves (then any ready model is better than nothing running).
    if (p === 'local' && (from === 'claude' || from === 'codex') && s.fallback !== 'any' && !isPaused(from)) continue;
    // Codex can't pause for approvals; with everything else unrestricted it would skip the checks.
    if (p === 'codex' && agent.role === 'worker' && s.autonomy === 'full' && s.approvals !== 'off') continue;
    const h = state.health[p];
    if (!h?.installed || !h.loggedIn || isLimited(p) || (early && nearLimit(p))) continue;
    if (isHostedId(p) && !enabledModels(p, s.models, state.health).length) continue;
    return p;
  }
  return null;
}

/** Before new work starts on `from`: if one of its usage windows is past the reserve in Settings,
 *  where to run it instead, so it doesn't run out mid-job. Null: stay (nowhere better to go, the
 *  fallback setting says wait, or it isn't nearly full). A provider that's already out is
 *  `fallbackFor`'s job. */
export function earlyMove(agent: Agent, from: Provider = agent.provider): RealProvider | null {
  // A worker already under way stays put; it moves only if the limit actually runs out.
  if (agent.role === 'worker' && agent.sessionId) return null;
  if (state.settings.fallback === 'off' || isLimited(from) || !nearLimit(from)) return null;
  return fallbackFor(agent, from, true);
}

let timer: NodeJS.Timeout | null = null;
let onReset: () => void = () => {};
/** Called when the earliest limit runs out, so held work can start again. */
export function whenReset(fn: () => void) {
  onReset = fn;
  arm();
}
function arm() {
  if (timer) clearTimeout(timer);
  timer = null;
  const next = Object.values(state.limits)
    .map((l) => l!.until)
    .filter((t) => t > Date.now())
    .sort((a, b) => a - b)[0];
  if (!next) return;
  // setTimeout can't wait longer than ~24 days; re-arm if it's further than a day out.
  const wait = Math.min(next - Date.now() + 2000, 86_400_000);
  timer = setTimeout(() => {
    timer = null;
    for (const [p, l] of Object.entries(state.limits)) if (l && l.until <= Date.now()) delete state.limits[p as RealProvider];
    changed();
    arm();
    onReset();
  }, wait);
  timer.unref?.();
}
