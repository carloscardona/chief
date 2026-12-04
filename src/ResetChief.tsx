import { useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { api } from './store';

type Mode = 'keep' | 'all';
interface Item {
  what: string;
  path?: string;
  bytes?: number;
  action: 'remove' | 'keep' | 'save';
  detail?: string;
}

const CHOICES: [Mode, string, string][] = [
  ['keep', 'Keep my keys and settings', 'AI accounts, connectors, n8n, bots, phone pairing and every setting stay. Chief starts empty but ready to work.'],
  ['all', 'Remove keys and settings too', 'As if Chief was just installed: you go through setup again.'],
];

const fmtBytes = (n?: number) => (n == null ? '' : n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const LABEL = { remove: 'Removed', keep: 'Kept', save: 'Saved' };

/** Settings › General › Reset Chief: start over from an empty Chief, keeping keys and settings or not.
 *  Typing "reset" and a yes on the Mac's screen guard it; the old folder goes to the Trash. */
export function ResetChief() {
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
    fetch(`/api/reset?mode=${mode}`)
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

  const ready = typed.trim().toLowerCase() === 'reset';
  const go = async () => {
    setBusy(true);
    setErr('');
    try {
      setResult(await api('POST', '/reset', { mode, confirm: typed }));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const close = () => (setOpen(false), setTyped(''), setErr(''), setMode('keep'));

  if (result)
    return (
      <div className="remove-chief">
        <h3>{result.demo ? 'Reset Chief (demo: nothing was reset)' : 'Chief was reset'}</h3>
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
          <p className="hint">
            {macApp ? 'Chief is starting again with nothing in it; this window reloads in a moment.' : 'Chief has stopped. Start it again to begin from scratch.'} If this was a mistake, put “chief
            before reset” back from the Trash as ~/.chief before emptying it.
          </p>
        )}
      </div>
    );

  return (
    <div className="remove-chief">
      <h3>Reset Chief</h3>
      {!open ? (
        <>
          <p className="hint">
            Start over as if Chief was just installed: every chat, project, goal, memory, playbook, skill and job, and the money it has tracked, goes. You choose whether your keys and settings stay.
          </p>
          <button className="btn small" onClick={() => setOpen(true)}>
            <RotateCcw size={13} /> Reset Chief…
          </button>
        </>
      ) : (
        <>
          <p className="bad">
            <b>This can’t be undone from inside Chief.</b> Everything below marked Removed goes to the Trash.
          </p>
          <div className="remove-choices" role="radiogroup">
            {CHOICES.map(([id, title, sub]) => (
              <label key={id} className={`remove-choice ${mode === id ? 'on' : ''}`}>
                <input type="radio" name="reset-mode" checked={mode === id} onChange={() => setMode(id)} />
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
          <label className="remove-typed">
            Type <b>reset</b> to confirm
            <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          <p className="hint">Chief asks once more on this Mac’s screen.</p>
          <div className="checkin-status">
            <button className="btn small danger" disabled={busy || !ready} onClick={go}>
              <RotateCcw size={13} /> {busy ? 'Waiting for your yes on the Mac…' : 'Reset Chief'}
            </button>
            <button className="btn small ghost" disabled={busy} onClick={close}>
              Cancel
            </button>
          </div>
          {err && <p className="bad">{err}</p>}
        </>
      )}
    </div>
  );
}
