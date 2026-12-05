import { useEffect, useState } from 'react';
import { Copy, Download, Flag, NotebookPen, Pencil, Plus, Trash2 } from 'lucide-react';
import type { AppState, Notebook, NotebookEntry, NoteKind, Project } from '../shared/types';
import { api } from './store';
import { FileLink, PathText } from './bits';

type Tab = 'notes' | NoteKind;
const TABS: [Tab, string][] = [
  ['decision', 'Decisions'],
  ['fact', 'Facts'],
  ['shipped', 'Shipped'],
  ['flag', 'Flags'],
  ['notes', 'Notes'],
];
const PLACEHOLDER: Record<NoteKind, string> = {
  decision: 'e.g. Leave Fri Apr 9 in the morning',
  fact: 'e.g. John Mayer at Sphere, Sat Apr 10, 8:00 PM (livenation.com)',
  shipped: 'e.g. trip-plan.md — day-by-day plan and budget',
  flag: 'e.g. Need the Hilton login to check award rates',
};

const send = (projectId: string, body: object) => api('POST', `/notebook/${projectId}`, body);
const sourceLabel = (s?: string) => (!s ? '' : s === 'user' ? 'you' : s === 'chief' ? 'Chief' : s.startsWith('agent ') ? 'an agent' : s);

/** Open blockers at the top of a project view. **Done** and **Dismiss** close one with no typing;
 *  **Answer…** opens a box in place for a reply (the Mac app's window has no prompt()). */
export function OpenFlags({ app, project }: { app: AppState; project: Project }) {
  const nb = app.notebooks?.[project.id];
  const open = nb?.entries.filter((e) => e.kind === 'flag' && e.status === 'open') ?? [];
  const [err, setErr] = useState('');
  const [answering, setAnswering] = useState<string | null>(null);
  const [how, setHow] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  if (!open.length) return null;
  const resolve = async (f: NotebookEntry, outcome?: 'done' | 'dismissed') => {
    if (!outcome && !how.trim()) return;
    setErr('');
    setBusy(f.id);
    try {
      await send(project.id, { action: 'resolve', id: f.id, outcome, resolution: outcome ? '' : how.trim() });
      setAnswering(null);
      setHow('');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="flags">
      <h3>
        Open flags <span className="muted">{open.length}</span>
      </h3>
      {open.map((f) => (
        <div key={f.id} className={`flag-row flag-${f.waitingOn ?? 'user'}`}>
          <Flag size={13} />
          <div className="grow">
            <span>{f.text}</span>
            <small className="muted">
              Waiting on {f.waitingOn === 'external' ? 'someone outside' : f.waitingOn === 'agent' ? 'an agent' : 'you'} · since {f.date}
              {f.task ? ` · ${app.tasks.find((t) => t.id === f.task)?.title ?? f.task}` : ''}
            </small>
            {answering === f.id ? (
              <form
                className="flag-resolve"
                onSubmit={(e) => {
                  e.preventDefault();
                  void resolve(f);
                }}
              >
                <input autoFocus value={how} onChange={(e) => setHow(e.target.value)} placeholder="Your answer, e.g. Yes, all 4 seats are there for 120k points" />
                <div className="flag-resolve-actions">
                  <button type="submit" className="btn small primary" disabled={!!busy || !how.trim()}>
                    {busy === f.id ? 'Saving…' : 'Send answer'}
                  </button>
                  <button type="button" className="btn ghost small" onClick={() => (setAnswering(null), setHow(''))}>
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <div className="flag-resolve-actions flag-quick">
                <button className="btn small" disabled={!!busy} onClick={() => void resolve(f, 'done')} title="It’s taken care of">
                  Done
                </button>
                <button className="btn small" disabled={!!busy} onClick={() => (setAnswering(f.id), setHow(''), setErr(''))} title="Reply with what you found or decided">
                  Answer…
                </button>
                <button className="btn ghost small" disabled={!!busy} onClick={() => void resolve(f, 'dismissed')} title="Not needed: close it, and Chief won’t pursue it">
                  Dismiss
                </button>
              </div>
            )}
          </div>
        </div>
      ))}
      {err && <p className="hint warn">{err}</p>}
    </section>
  );
}

/** The project's notebook: decisions, facts, what shipped, flags and free-text notes. */
export function NotebookSection({ app, project }: { app: AppState; project: Project }) {
  const nb: Notebook | undefined = app.notebooks?.[project.id];
  const [tab, setTab] = useState<Tab>('decision');
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const [why, setWhy] = useState('');
  const [waiting, setWaiting] = useState<'user' | 'external' | 'agent'>('user');
  const [editing, setEditing] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [notes, setNotes] = useState<string | null>(null);
  const [showOld, setShowOld] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    setAdding(false);
    setEditing(null);
    setShowOld(false);
    setErr('');
  }, [tab, project.id]);

  if (!nb) return null;
  const run = async (body: object, after?: () => void) => {
    setErr('');
    try {
      await send(project.id, body);
      after?.();
    } catch (e: any) {
      setErr(e.message);
    }
  };
  const of = (k: NoteKind) => nb.entries.filter((e) => e.kind === k);
  const isOld = (e: NotebookEntry) => (e.kind === 'decision' && !!e.superseded) || (e.kind === 'flag' && e.status === 'resolved');
  const count = (k: Tab) => (k === 'notes' ? (nb.notes ? 1 : 0) : of(k).filter((e) => !isOld(e)).length);
  const list = tab === 'notes' ? [] : of(tab);
  const current = list.filter((e) => !isOld(e));
  const old = list.filter(isOld);

  const row = (e: NotebookEntry) => (
    <div key={e.id} className={`nb-row ${isOld(e) ? 'old' : ''}`}>
      {editing === e.id ? (
        <div className="nb-edit">
          <input
            value={editText}
            onChange={(x) => setEditText(x.target.value)}
            autoFocus
            onKeyDown={(x) => x.key === 'Enter' && run({ action: 'edit', id: e.id, text: editText }, () => setEditing(null))}
          />
          <button className="btn small" onClick={() => run({ action: 'edit', id: e.id, text: editText }, () => setEditing(null))}>
            Save
          </button>
          <button className="btn ghost small" onClick={() => setEditing(null)}>
            Cancel
          </button>
        </div>
      ) : (
        <>
          <div className="grow">
            <span className="nb-text">
              <PathText text={e.text} />
            </span>
            {e.kind === 'shipped' && shippedFile(e.text, project.path) && (
              <FileLink className="nb-file" path={shippedFile(e.text, project.path)!} title="Open this file">
                <Download size={11} /> Open
              </FileLink>
            )}
            {e.resolution && <span className="nb-why">→ {e.resolution}</span>}
            {e.why && <span className="nb-why">Why: {e.why}</span>}
            <small className="muted">
              {e.date}
              {e.kind === 'flag' && e.status === 'open' ? ` · waiting on ${e.waitingOn ?? 'user'}` : ''}
              {e.resolvedOn ? ` · resolved ${e.resolvedOn}` : ''}
              {e.superseded ? (e.superseded === 'withdrawn' ? ' · withdrawn' : ` · replaced by ${e.superseded}`) : ''}
              {e.source ? ` · ${sourceLabel(e.source)}` : ''}
            </small>
          </div>
          {!isOld(e) && !nb.error && (
            <>
              <button
                className="icon-btn ghost"
                title="Edit"
                onClick={() => {
                  setEditing(e.id);
                  setEditText(e.text);
                }}
              >
                <Pencil size={12} />
              </button>
              <button
                className="icon-btn ghost"
                title={e.kind === 'decision' ? 'Withdraw (kept, crossed out)' : 'Delete'}
                onClick={() => confirm(e.kind === 'decision' ? 'Withdraw this decision? It stays in the notebook, crossed out.' : 'Delete this entry?') && run({ action: 'remove', id: e.id })}
              >
                <Trash2 size={12} />
              </button>
            </>
          )}
        </>
      )}
    </div>
  );

  return (
    <section className="notebook">
      <h3>
        <NotebookPen size={13} /> Notebook
      </h3>
      <p className="nb-path muted" title={nb.path}>
        {nb.exists ? (
          <FileLink path={nb.path} className="nb-path-link" title="Read the notebook">
            {nb.path.replace(/^\/Users\/[^/]+/, '~')}
          </FileLink>
        ) : (
          nb.path.replace(/^\/Users\/[^/]+/, '~')
        )}
        <button className="icon-btn ghost" title="Copy the file’s path" onClick={() => navigator.clipboard?.writeText(nb.path)}>
          <Copy size={11} />
        </button>
      </p>
      {nb.error ? (
        <p className="hint warn">{nb.error}</p>
      ) : (
        <>
          <div className="nb-tabs">
            {TABS.map(([id, label]) => (
              <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
                {label}
                {count(id) > 0 && <small>{count(id)}</small>}
              </button>
            ))}
          </div>

          {tab === 'notes' ? (
            notes === null ? (
              <div className="nb-notes">
                {nb.notes ? <p>{nb.notes}</p> : <p className="muted">No notes. Context that isn’t a decision, fact or blocker goes here.</p>}
                <button className="btn ghost small" onClick={() => setNotes(nb.notes)}>
                  <Pencil size={12} /> Edit notes
                </button>
              </div>
            ) : (
              <div className="nb-notes">
                <textarea value={notes} onChange={(x) => setNotes(x.target.value)} rows={5} />
                <div className="nb-actions">
                  <button className="btn small" onClick={() => run({ action: 'notes', text: notes }, () => setNotes(null))}>
                    Save
                  </button>
                  <button className="btn ghost small" onClick={() => setNotes(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            )
          ) : (
            <>
              {current.length === 0 && !adding && (
                <p className="muted nb-empty">
                  {tab === 'decision'
                    ? 'No decisions yet. Chief records them as you make them.'
                    : tab === 'fact'
                      ? 'No facts yet. Agents file what they checked, so the next one doesn’t look it up again.'
                      : tab === 'shipped'
                        ? 'Nothing shipped yet.'
                        : 'No open flags.'}
                </p>
              )}
              {current.map(row)}
              {old.length > 0 && (
                <button className="btn ghost small nb-old" onClick={() => setShowOld(!showOld)}>
                  {showOld ? 'Hide' : 'Show'} {old.length} {tab === 'flag' ? 'resolved' : 'replaced or withdrawn'}
                </button>
              )}
              {showOld && old.map(row)}
              {adding ? (
                <div className="nb-add">
                  <input placeholder={PLACEHOLDER[tab as NoteKind]} value={text} onChange={(x) => setText(x.target.value)} autoFocus />
                  {tab === 'decision' && <input placeholder="Why (optional)" value={why} onChange={(x) => setWhy(x.target.value)} />}
                  {tab === 'flag' && (
                    <select value={waiting} onChange={(x) => setWaiting(x.target.value as any)}>
                      <option value="user">Waiting on me</option>
                      <option value="external">Waiting on someone outside</option>
                      <option value="agent">Waiting on an agent</option>
                    </select>
                  )}
                  <div className="nb-actions">
                    <button
                      className="btn small"
                      disabled={!text.trim()}
                      onClick={() =>
                        run({ action: 'add', kind: tab, text, why: why || undefined, waiting_on: waiting }, () => {
                          setText('');
                          setWhy('');
                          setAdding(false);
                        })
                      }
                    >
                      Add
                    </button>
                    <button className="btn ghost small" onClick={() => setAdding(false)}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button className="btn ghost small" onClick={() => setAdding(true)}>
                  <Plus size={12} /> Add {tab === 'flag' ? 'a flag' : tab === 'shipped' ? 'a deliverable' : `a ${tab}`}
                </button>
              )}
            </>
          )}
        </>
      )}
      {err && <p className="hint warn">{err}</p>}
    </section>
  );
}

/** A Shipped entry starts with the file's path ("trip-plan.md — day-by-day plan"): its full path. */
function shippedFile(text: string, projectPath: string): string | null {
  const m = /^`?([^\s`]+\.[A-Za-z0-9]{1,8})`?(?=\s|$)/.exec(text.trim());
  if (!m) return null;
  const p = m[1];
  return p.startsWith('/') || p.startsWith('~/') ? p : `${projectPath.replace(/\/$/, '')}/${p.replace(/^\.\//, '')}`;
}
