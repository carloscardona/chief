import { Download, X } from 'lucide-react';
import type { AppState } from '../shared/types';
import { api } from './store';

/** "Chief 0.1.8 is available": Download starts the installer, and What's new opens the release page,
 *  until it's closed for that version. */
export function UpdateNotice({ app }: { app: AppState }) {
  const u = app.update;
  if (!u?.latest || !u.url || u.dismissed === u.latest) return null;
  return (
    <div className="update-notice" role="status">
      <span>
        Chief {u.latest} is available <small>(you have {u.current})</small>
      </span>
      <a className="btn small primary" href={u.download ?? u.url} target="_blank" rel="noreferrer">
        <Download size={13} /> Download
      </a>
      {u.download && (
        <a className="btn small ghost" href={u.url} target="_blank" rel="noreferrer">
          What’s new
        </a>
      )}
      <button className="icon-btn ghost" title="Not now" aria-label="Close" onClick={() => api('POST', '/updates/dismiss', { version: u.latest }).catch(() => {})}>
        <X size={14} />
      </button>
    </div>
  );
}
