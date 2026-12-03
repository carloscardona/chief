// How much of each subscription is used. Claude Code reports it in its rate_limit_event lines, Codex
// writes it to its session file after each answer, and a hosted provider's key (OpenRouter, Stav) may
// have a credit limit.
// Shared by the server (which routes work away from a nearly full subscription) and the interface.
import type { AppState, Provider, ProviderUsage, UsageWindow } from './types.ts';
import { isHostedId } from './hosted.ts';

/** With no reset time, trust a reading this long. */
const STALE_MS = 60 * 60_000;

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
/** Codex says 85 (and can go past 100). */
const pct = (v: unknown) => {
  const n = num(v);
  return n === undefined ? undefined : Math.min(100, n);
};
/** Claude Code's stream says 0.85 (its /usage screen says 85; a figure over 1 is read that way). */
const share = (v: unknown) => {
  const n = num(v);
  return n === undefined ? undefined : Math.min(100, n <= 1 ? n * 100 : n);
};

/** A Claude Code `rate_limit_event`'s rate_limit_info as a usage window. Null if it names none. */
export function claudeWindow(i: any): UsageWindow | null {
  if (!i || typeof i !== 'object' || !['allowed', 'allowed_warning', 'rejected'].includes(i.status)) return null;
  const kind = typeof i.rateLimitType === 'string' && i.rateLimitType ? i.rateLimitType : '';
  if (!kind) return null;
  const resetsAt = typeof i.resetsAt === 'number' && i.resetsAt > 0 ? (i.resetsAt < 1e12 ? i.resetsAt * 1000 : i.resetsAt) : undefined;
  // Without a utilization figure, a warning still says which threshold was passed.
  const usedPct = i.status === 'rejected' ? 100 : (share(i.utilization) ?? (i.status === 'allowed_warning' ? share(i.surpassedThreshold) : undefined));
  return { kind, usedPct, resetsAt, warning: i.status !== 'allowed' || undefined };
}

/** Codex's rate_limits snapshot (a `token_count` event in its session file) as usage windows. Only
 *  the account's own Codex limit: per-model limits carry another limit_id. */
export function codexWindows(rl: any): UsageWindow[] {
  if (!rl || typeof rl !== 'object') return [];
  if (rl.limit_id != null && rl.limit_id !== 'codex') return [];
  const out: UsageWindow[] = [];
  for (const w of [rl.primary, rl.secondary]) {
    if (!w || typeof w !== 'object') continue;
    const usedPct = pct(w.used_percent);
    if (usedPct === undefined) continue;
    const mins = Number(w.window_minutes);
    const resetsAt = typeof w.resets_at === 'number' && w.resets_at > 0 ? w.resets_at * 1000 : undefined;
    out.push({ kind: Number.isFinite(mins) && mins > 0 ? `${mins}m` : 'codex', usedPct, resetsAt, warning: rl.rate_limit_reached_type ? true : undefined });
  }
  return out;
}

/** A hosted provider (OpenRouter, Stav): a key with a credit limit, as one window. Credit without a
 *  limit isn't a percentage. */
export function creditWindow(or: { limit?: number | null; remaining?: number | null; checkedAt?: number } | null | undefined): UsageWindow | null {
  if (!or || !or.limit || or.limit <= 0 || or.remaining == null) return null;
  return { kind: 'credit', usedPct: Math.max(0, Math.min(100, ((or.limit - or.remaining) / or.limit) * 100)) };
}

/** New readings replace older ones for the same window; the others stay. */
export function mergeUsage(old: ProviderUsage | undefined, windows: UsageWindow[], now = Date.now()): ProviderUsage {
  const byKind = new Map((old?.windows ?? []).map((w) => [w.kind, w]));
  for (const w of windows) byKind.set(w.kind, w);
  return { windows: [...byKind.values()], at: now };
}

/** The windows that still mean something: not past their reset, and not too old to trust. */
export function liveWindows(u: ProviderUsage | undefined, now = Date.now()): UsageWindow[] {
  if (!u) return [];
  return u.windows.filter((w) => (w.resetsAt ? w.resetsAt > now : now - u.at < STALE_MS));
}

/** A provider's usage windows that Chief can trust now: Claude's and Codex's last reports, or the
 *  hosted provider key's credit limit. */
export function windowsFor(app: Pick<AppState, 'usage' | 'openrouter' | 'stav'>, p: Provider, now = Date.now()): UsageWindow[] {
  if (isHostedId(p)) {
    const w = creditWindow(app[p]);
    return w ? [w] : [];
  }
  return p === 'claude' || p === 'codex' ? liveWindows(app.usage?.[p], now) : [];
}

/** How full a window counts as: its share used, or, for a bare warning, the reserve itself. */
const fill = (w: UsageWindow, reserve: number) => w.usedPct ?? (w.warning ? reserve : 0);

/** The window past the reserve (the fullest one), if any. `reserve` 0 means never. */
export function overReserve(windows: UsageWindow[], reserve: number): UsageWindow | undefined {
  if (!(reserve > 0)) return undefined;
  return windows.filter((w) => fill(w, reserve) >= reserve).sort((a, b) => fill(b, reserve) - fill(a, reserve))[0];
}

/** "5-hour", "weekly", "weekly Opus", "credit". */
export function windowName(kind: string): string {
  const named: Record<string, string> = {
    five_hour: '5-hour',
    seven_day: 'weekly',
    seven_day_opus: 'weekly Opus',
    seven_day_sonnet: 'weekly Sonnet',
    seven_day_overage_included: 'weekly',
    overage: 'extra usage',
    credit: 'credit',
    codex: 'usage',
  };
  if (named[kind]) return named[kind];
  const m = /^(\d+)m$/.exec(kind);
  if (!m) return kind.replace(/_/g, ' ');
  const mins = Number(m[1]);
  if (mins === 10080) return 'weekly';
  if (mins % 1440 === 0) return `${mins / 1440}-day`;
  if (mins % 60 === 0) return `${mins / 60}-hour`;
  return `${mins}-minute`;
}

/** "5-hour 62% · weekly 30%", fullest first. Empty when nothing is known. */
export function usageText(windows: UsageWindow[]): string {
  return [...windows]
    .sort((a, b) => (b.usedPct ?? (b.warning ? 101 : -1)) - (a.usedPct ?? (a.warning ? 101 : -1)))
    .map((w) => `${windowName(w.kind)} ${w.usedPct !== undefined ? `${Math.round(w.usedPct)}%` : w.warning ? 'nearly used up' : 'fine'}`)
    .join(' · ');
}

/** The fullest window's share, for a short tag. */
export const fullest = (windows: UsageWindow[]) => Math.max(-1, ...windows.map((w) => w.usedPct ?? -1));
