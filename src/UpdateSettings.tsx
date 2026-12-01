import { useState } from 'react';
import { Check, RefreshCw } from 'lucide-react';
import type { AppState, Settings } from '../shared/types';
import { api } from './store';
import { Field, Seg } from './bits';

/** Settings › Phone & alerts › Updates: whether Chief looks for a newer version, and "Check now". */
export function UpdateSettings({ app, s, save }: { app: AppState; s: Settings; save: (p: Partial<Settings>) => void }) {
  const [busy, setBusy] = useState(false);
  const u = app.update;
  const check = async () => {
    setBusy(true);
    await api('POST', '/updates/check').catch(() => {});
    setBusy(false);
  };
  const status = !u?.checkedAt ? '' : u.problem ? `Couldn’t check: ${u.problem}.` : u.latest ? `Chief ${u.latest} is available.` : `You have the latest version${u.current ? ` (${u.current})` : ''}.`;
  // When it last asked, so pressing Check now visibly does something even when nothing changed.
  const when = !u?.checkedAt ? '' : Date.now() - u.checkedAt < 60_000 ? 'just now' : new Date(u.checkedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return (
    <>
      <h3>Updates</h3>
      <Field label="Look for new versions">
        <Seg
          value={s.checkUpdates === false ? 'off' : 'on'}
          onChange={(v) => save({ checkUpdates: v === 'on' })}
          options={[
            ['on', 'Once a day'],
            ['off', 'Off'],
          ]}
        />
      </Field>
      <div className="checkin-status">
        <button className="btn small" onClick={check} disabled={busy}>
          <RefreshCw size={13} /> {busy ? 'Checking…' : 'Check now'}
        </button>
        {u?.latest && u.url && (
          <a className="btn small primary" href={u.download ?? u.url} target="_blank" rel="noreferrer">
            Download {u.latest}
          </a>
        )}
        {u?.latest && u.download && (
          <a className="btn small ghost" href={u.url} target="_blank" rel="noreferrer">
            What’s new
          </a>
        )}
        {status && !busy && (
          <span className={u?.problem ? 'bad' : 'muted'}>
            {!u?.problem && !u?.latest && <Check size={13} />} {status} Checked {when}.
          </span>
        )}
      </div>
      <p className="hint">Chief asks GitHub for its newest release and shows a notice with a download link; it never installs anything by itself. Nothing about you is sent.</p>
    </>
  );
}
