import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { api } from './store';

type Mode = 'keep' | 'takeaway' | 'all';
interface Item {
  what: string;
  path?: string;
  bytes?: number;
  action: 'remove' | 'keep' | 'save';
  detail?: string;
}

const CHOICES: [Mode, string, string][] = [
  ['keep', 'Remove the app, keep my data', 'Reinstall later and pick up where you left off.'],
  ['takeaway', 'Remove everything, save a takeaway', 'Playbooks, skills, chats and memory go to a folder in Downloads first.'],
  ['all', 'Remove everything', 'Nothing of Chief is left on this Mac.'],
];

const fmtBytes = (n?: number) => (n == null ? '' : n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const LABEL = { remove: 'Removed', keep: 'Kept', save: 'Saved' };

/** Settings › General › Remove Chief: what goes and what stays, picked by the user, then a yes on the Mac's screen. */
export function RemoveChief() {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>('keep');
  const [items, setItems] = useState<Item[]>([]);
  const [macApp, setMacApp] = useState(true);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [result, setResult] = useState<{ done: string[]; problems: string[]; demo?: boolean } | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    fetch(`/api/uninstall?mode=${mode}`)
      .then((r) => r.json())
      .then((d) => {
        if (!live) return;
        setItems(d.items ?? []);
        setMacApp(d.macApp !== false);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [open, mode]);

  const go = async () => {
    setBusy(true);
    setErr('');
    try {
      setResult(await api('POST', '/uninstall', { mode, confirm: typed }));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (result)
    return (
      <div className="remove-chief">
        <h3>{result.demo ? 'Remove Chief (demo: nothing was removed)' : 'Chief was removed'}</h3>
        <ul>
          {result.done.map((d, i) => (
            <li key={i}>{d}</li>
          ))}
          {result.problems.map((p, i) => (
            <li key={`p${i}`} className="bad">
              {p}
            </li>
          ))}
        </ul>
        {!result.demo && (
          <p className="hint">{macApp ? 'The app moves itself to the Trash and quits now.' : 'Chief has stopped. Drag the Chief app to the Trash to finish.'} Empty the Trash to free the space.</p>
        )}
      </div>
    );

  return (
    <div className="remove-chief">
      <h3>Remove Chief</h3>
      {!open ? (
        <>
          <p className="hint">Take Chief off this Mac properly: the app, starting at login, phone access and its Keychain secrets, and its data if you like. Your project folders are never touched.</p>
          <button className="btn small" onClick={() => setOpen(true)}>
            <Trash2 size={13} /> Remove Chief…
          </button>
        </>
      ) : (
        <>
          <div className="remove-choices" role="radiogroup">
            {CHOICES.map(([id, title, sub]) => (
              <label key={id} className={`remove-choice ${mode === id ? 'on' : ''}`}>
                <input type="radio" name="remove-mode" checked={mode === id} onChange={() => setMode(id)} />
                <span>
                  <b>{title}</b>
                  <small>{sub}</small>
                </span>
              </label>
            ))}
          </div>
          <ul className="remove-items">
            {items.map((i, n) => (
              <li key={n} className={`remove-${i.action}`}>
                <span className="remove-tag">{LABEL[i.action]}</span>
                <span>
                  {i.what}
                  {i.detail && <small> · {i.detail}</small>}
                  {i.path && (
                    <small className="mono">
                      {' '}
                      {i.path}
                      {i.bytes != null ? ` (${fmtBytes(i.bytes)})` : ''}
                    </small>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {mode !== 'keep' && (
            <label className="remove-typed">
              Type <b>remove</b> to confirm
              <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
            </label>
          )}
          <p className="hint">Chief asks once more on this Mac’s screen. Folders go to the Trash; Keychain secrets can’t be brought back.</p>
          <div className="checkin-status">
            <button className="btn small danger" disabled={busy || (mode !== 'keep' && typed.trim().toLowerCase() !== 'remove')} onClick={go}>
              <Trash2 size={13} /> {busy ? 'Waiting for your yes on the Mac…' : 'Remove Chief'}
            </button>
            <button className="btn small ghost" disabled={busy} onClick={() => (setOpen(false), setTyped(''), setErr(''))}>
              Cancel
            </button>
          </div>
          {err && <p className="bad">{err}</p>}
        </>
      )}
    </div>
  );
}
