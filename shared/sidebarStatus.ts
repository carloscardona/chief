// What the sidebar says about each way Chief runs agents: Claude, Codex, local models, and one row
// for the AI gateways (OpenRouter, Stav) that have a key. Pure, so it can be tested.
import type { AppState, RealProvider } from './types.ts';
import { HOSTED, HOSTED_IDS, type HostedId } from './hosted.ts';
import { PROVIDER_LABEL } from './models.ts';
import { isAcpId } from './acp.ts';
import { fullest, overReserve, usageText, windowsFor } from './usage.ts';

export interface SidebarStatus {
  label: string;
  /** "Ready", "62% used", "Paused", "Sign in"… */
  text: string;
  dot: 'ok' | 'warn' | 'off';
  /** Show the text as a warning: limit reached, or past the usage reserve. */
  warn: boolean;
  /** Tooltip. */
  title: string;
  /** Ready, not paused, not at a limit: it can take work now. */
  usable: boolean;
  paused: boolean;
}

type App = Pick<AppState, 'health' | 'limits' | 'settings' | 'usage' | 'openrouter' | 'stav'>;

const LABEL: Record<RealProvider, string> = { ...PROVIDER_LABEL, local: 'Local models' };

/** One provider's line. */
export function providerStatus(app: App, k: RealProvider, now = Date.now()): SidebarStatus {
  const h = app.health[k];
  const ok = !!h && h.installed && h.loggedIn;
  const lim = app.limits?.[k];
  const limited = ok && !!lim && lim.until > now;
  const paused = !!app.settings.paused?.[k];
  const used = windowsFor(app, k, now);
  const pct = fullest(used);
  const near = !!overReserve(used, app.settings.usageReserve ?? 0);
  const text = paused
    ? 'Paused'
    : limited
      ? 'Limit reached'
      : ok && pct >= 0
        ? `${Math.round(pct)}% used`
        : ok
          ? 'Ready'
          : h?.outdated
            ? 'Update'
            : h?.needsSignIn
              ? 'Sign in'
              : !h || h.detail === 'checking…'
                ? '…'
                : k === 'local' || isAcpId(k)
                  ? h.installed
                    ? 'No models'
                    : 'Off'
                  : h.installed
                    ? 'Sign in'
                    : 'Not installed';
  return {
    label: LABEL[k],
    text,
    dot: paused ? 'off' : limited ? 'warn' : ok ? 'ok' : 'off',
    warn: (limited || near) && !paused,
    title: limited && lim ? lim.message : [(h?.detail ?? '').replace(/`/g, ''), usageText(used) && `Used: ${usageText(used)}`].filter(Boolean).join('\n'),
    usable: ok && !paused && !limited,
    paused,
  };
}

/** The gateways with a key saved: only those get a say in the sidebar. */
export const gatewaysInUse = (app: App): HostedId[] => HOSTED_IDS.filter((id) => !!app.health[id] && !!app[id]);

/** One row for all the AI gateways in use, or null with none. It reads as the best of them (one
 *  ready is enough to say Ready); the tooltip lists each one. */
export function gatewayStatus(app: App, now = Date.now()): SidebarStatus | null {
  const ids = gatewaysInUse(app);
  if (!ids.length) return null;
  const each = ids.map((id) => providerStatus(app, id, now));
  const title = ids.map((id, i) => `${HOSTED[id].name}: ${each[i].text}${each[i].title ? ` (${each[i].title.replace(/\n/g, '; ')})` : ''}`).join('\n');
  const paused = each.every((s) => s.paused);
  // The one to show: a usable one (the fullest, so a warning isn't hidden), else one that isn't
  // paused (it says what to do next), else the first.
  const usable = each.filter((s) => s.usable);
  const pick = usable.length ? usable.reduce((a, b) => (pctOf(b.text) > pctOf(a.text) ? b : a)) : (each.find((s) => !s.paused) ?? each[0]);
  return { ...pick, label: 'AI gateways', title, paused };
}

const pctOf = (text: string) => {
  const m = /^(\d+)% used$/.exec(text);
  return m ? Number(m[1]) : -1;
};
