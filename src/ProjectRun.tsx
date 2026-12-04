import { useEffect, useState } from 'react';
import { ExternalLink, Loader2, Square } from 'lucide-react';
import type { Project } from '../shared/types';
import { api } from './store';

type Status = { canOpen: boolean; kind: string; starting: boolean; url: string | null };

/** Open an address in the user's browser. In the Mac app a page can't open a window after waiting
 *  for the server, so the app is asked to; elsewhere a new tab. */
export function openInBrowser(url: string) {
  const mac = (window as any).webkit?.messageHandlers?.chief;
  if (mac) mac.postMessage({ type: 'open', url });
  else window.open(url, '_blank', 'noopener');
}

/** "Open": Chief runs the project's page and opens it in the browser. Nothing to type in Terminal. */
export function ProjectRun({ project, agentsBusy }: { project: Project; agentsBusy: number }) {
  const [st, setSt] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = `/projects/${encodeURIComponent(project.id)}/run`;
  const base = `/api${run}`;
  const load = () =>
    fetch(base)
      .then((r) => (r.ok ? r.json() : null))
      .then(setSt)
      .catch(() => setSt(null));
  useEffect(() => {
    setError('');
    load();
  }, [project.id, agentsBusy]);

  if (!st?.canOpen) return null;
  const open = async () => {
    if (st.url) return openInBrowser(st.url);
    setBusy(true);
    setError('');
    try {
      openInBrowser((await api('POST', run)).url);
    } catch (e: any) {
      setError(e?.message || 'Chief couldn’t start it.');
    }
    setBusy(false);
    load();
  };
  const stop = async () => {
    await api('DELETE', run).catch(() => {});
    load();
  };
  return (
    <section className="project-run">
      <div className="pr-row">
        <button className="btn primary" onClick={open} disabled={busy}>
          {busy ? <Loader2 size={14} className="spin" /> : <ExternalLink size={14} />}
          {busy ? 'Starting…' : 'Open'}
        </button>
        {st.url ? (
          <>
            <a className="pr-url" href={st.url} onClick={(e) => (e.preventDefault(), openInBrowser(st.url!))} title="Open in your browser">
              {st.url.replace(/^https?:\/\//, '').replace(/\/$/, '')}
            </a>
            <button className="btn ghost small" onClick={stop} title="Stop running it">
              <Square size={11} /> Stop
            </button>
          </>
        ) : (
          <span className="pr-note">{busy ? 'Getting the page ready on this Mac' : 'See it in your browser'}</span>
        )}
      </div>
      {error && <pre className="pr-error">{error}</pre>}
    </section>
  );
}
