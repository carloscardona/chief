// How full each subscription is (shared/usage.ts reads the providers' reports). Chief keeps the last
// reading per provider, shows it, and moves new work off a subscription that's past the reserve set in
// Settings, so a job doesn't start on a plan that's about to run out (limits.ts `earlyMove`).
import type { Provider, Settings, UsageWindow } from '../shared/types.ts';
import { changed, state } from './store.ts';
import { mergeUsage, overReserve, usageText, windowName, windowsFor } from '../shared/usage.ts';
import { PROVIDER_NAME } from './limits.ts';

/** Only the subscriptions that report usage. Local models and the hosted providers' credit are read elsewhere. */
const reports = (p: Provider): p is 'claude' | 'codex' => p === 'claude' || p === 'codex';

/** A provider reported its usage. */
export function noteUsage(p: Provider, windows: UsageWindow[], now = Date.now()) {
  if (!reports(p) || !windows.length) return;
  state.usage = { ...state.usage, [p]: mergeUsage(state.usage?.[p], windows, now) };
  changed();
}

/** The usage windows Chief can trust right now. */
export const windowsOf = (p: Provider, now = Date.now()) => windowsFor(state, p, now);

/** The window that's past the reserve in Settings, if any: new work should go elsewhere. */
export function nearLimit(p: Provider, now = Date.now()): UsageWindow | undefined {
  return overReserve(windowsOf(p, now), state.settings.usageReserve ?? 0);
}

/** "Claude's 5-hour limit is 92% used". */
export function nearlyUsed(p: Provider, w: UsageWindow) {
  const name = PROVIDER_NAME[p];
  return w.usedPct !== undefined ? `${name}'s ${windowName(w.kind)} limit is ${Math.round(w.usedPct)}% used` : `${name}'s ${windowName(w.kind)} limit is nearly used up`;
}

/** "5-hour 62% · weekly 30%" for a provider, or ''. */
export const usageLine = (p: Provider) => usageText(windowsOf(p));

/** Settings: the reserve is off (0) or between 50% and 99%. */
export function applyUsageReserve(b: Record<string, unknown>, s: Settings): boolean {
  const v = Number(b.usageReserve);
  if (b.usageReserve === undefined || !Number.isInteger(v) || !(v === 0 || (v >= 50 && v <= 99)) || v === s.usageReserve) return false;
  s.usageReserve = v;
  return true;
}
