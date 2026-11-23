import { useState } from 'react';
import { Eye, Pause, Play, RefreshCw, Trash2 } from 'lucide-react';
import type { AppState, Watch } from '../shared/types';
import { fmtWhen } from '../shared/describe';
import { inView } from './bits';
import { api } from './store';

const ago = (t: number, now: number) => {
  const min = Math.max(0, Math.round((now - t) / 60_000));
  return min < 1 ? 'just now' : min < 60 ? `${min} min ago` : min < 24 * 60 ? `${Math.round(min / 60)} h ago` : fmtWhen(t, now);
};
const every = (min: number) => (min >= 1440 ? 'daily' : min >= 60 ? (min === 60 ? 'every hour' : `every ${Math.round(min / 60)} hours`) : `every ${min} min`);

/** What Chief is watching for, under Upcoming: one row per watch, with Check now, Pause and Delete. */
export function WatchRows({ app, projectId, now, projectLink }: { app: AppState; projectId: string | null; now: number; projectLink: (id: string) => React.ReactNode }) {
  const watches = (app.watches ?? []).filter((w) => inView(w.projectId, projectId));
  if (!watches.length) return null;
  return (
    <>
      <h4 className="up-group">Watching</h4>
      <div className="upcoming">
        {watches.map((w) => (
          <WatchRow key={w.id} w={w} now={now} project={!projectId && w.projectId ? projectLink(w.projectId) : null} />
        ))}
      </div>
    </>
  );
}

function WatchRow({ w, now, project }: { w: Watch; now: number; project: React.ReactNode }) {
  const [busy, setBusy] = useState(false);
  const paused = w.status === 'paused';
  const last = w.hits.at(-1);
  const check = async () => {
    setBusy(true);
    await api('POST', `/watches/${w.id}`, { action: 'check' }).catch(() => {});
    setBusy(false);
  };
  const status = paused ? 'Paused' : w.lastProblem ? 'Couldn’t check' : w.lastResult;
  return (
    <div
      className={`up-row ${paused ? 'paused' : ''}`}
      title={`Watching for: ${w.condition}${last ? `\n\nLast found ${fmtWhen(last.at, now)}: ${last.summary}` : ''}${w.lastProblem ? `\n\nProblem: ${w.lastProblem}` : ''}`}
    >
      <Eye size={14} className="up-icon" />
      <div className="up-body">
        <span className="up-title">{w.title}</span>
        <span className="up-sub">
          <b className={`up-when ${w.lastProblem ? 'up-problem' : ''}`}>{status}</b>
          <span>
            {every(w.everyMin)}
            {w.lastCheck ? ` · checked ${ago(w.lastCheck, now)}` : ''}
          </span>
          {project}
        </span>
        <span className="up-note">{w.condition}</span>
        {w.lastProblem && <span className="up-note up-problem">{w.lastProblem}</span>}
        {last && (
          <span className="up-note">
            Found {ago(last.at, now)}: {last.summary}
          </span>
        )}
      </div>
      <div className="up-actions">
        <button className="icon-btn ghost" title="Check now" disabled={busy || paused} onClick={check}>
          <RefreshCw size={13} className={busy ? 'spin' : ''} />
        </button>
        <button className="icon-btn ghost" title={paused ? 'Resume' : 'Pause'} onClick={() => api('POST', `/watches/${w.id}`, { action: paused ? 'resume' : 'pause' })}>
          {paused ? <Play size={13} /> : <Pause size={13} />}
        </button>
        <button className="icon-btn ghost" title="Stop watching" onClick={() => confirm(`Stop watching “${w.title}”?`) && api('DELETE', `/watches/${w.id}`)}>
          <Trash2 size={13} />
        </button>
      </div>
    </div>
  );
}
