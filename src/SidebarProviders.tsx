import type { AppState } from '../shared/types';
import { gatewayStatus, providerStatus, type SidebarStatus } from '../shared/sidebarStatus';

/** The sidebar's status lines: Claude, Codex, local models, one line for the AI gateways that
 *  have a key, and OpenCode once it's set up. Each opens Settings. */
export function SidebarProviders({ app, onSettings }: { app: AppState; onSettings: () => void }) {
  const rows: SidebarStatus[] = (['claude', 'codex', 'local'] as const).filter((k) => !!app.health[k]).map((k) => providerStatus(app, k));
  const gateways = gatewayStatus(app);
  if (gateways) rows.push(gateways);
  if (app.health.opencode?.installed) rows.push(providerStatus(app, 'opencode'));
  return (
    <>
      {rows.map((r) => (
        <button key={r.label} className="health" onClick={onSettings} title={r.title}>
          <i className={`dot dot-${r.dot}`} />
          <span className="grow">{r.label}</span>
          <span className={r.warn ? 'limit-tag' : 'muted'}>{r.text}</span>
        </button>
      ))}
    </>
  );
}
