import { useEffect, useState } from 'react';
import { BookOpen, Pencil, Trash2, X } from 'lucide-react';
import type { AppState } from '../shared/types';
import { api } from './store';
import { MD } from './bits';
import { MakeSkillButton } from './PlaybookSkills';

const when = (t?: number) => (t ? new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '');

/** The saved playbooks: read, edit (the file as it is) or delete. */
export function PlaybooksModal({ app, onClose }: { app: AppState; onClose: () => void }) {
  const [open, setOpen] = useState<string | null>(app.playbooks[0]?.slug ?? null);
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const info = app.playbooks.find((p) => p.slug === open);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    setDraft(null);
    setErr('');
    if (!open) return setText('');
    fetch(`/api/playbooks/${open}`)
      .then((r) => r.json())
      .then((d) => setText(d.text ?? ''))
      .catch(() => setText(''));
  }, [open, info?.updatedAt]);

  const body = text.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const save = async () => {
    try {
      await api('POST', `/playbooks/${open}`, { text: draft });
      setText(draft!);
      setDraft(null);
      setErr('');
    } catch (e: any) {
      setErr(e.message);
    }
  };
  const remove = async () => {
    if (!info || !confirm(`Delete the playbook “${info.name}”? Chief won’t use it again.`)) return;
    await api('DELETE', `/playbooks/${info.slug}`);
    setOpen(app.playbooks.find((p) => p.slug !== info.slug)?.slug ?? null);
  };

  return (
    <>
      <div className="scrim strong" onClick={onClose} />
      <section className="modal playbooks" role="dialog" aria-label="Playbooks">
        <header>
          <h2>Playbooks</h2>
          <button className="icon-btn ghost" onClick={onClose}>
            <X size={17} />
          </button>
        </header>
        <div className="modal-body">
          <p className="hint">
            How jobs were done well before, so Chief can do them the same way next time. Chief offers to save one after a job that’s likely to come up again, and improves it as it learns. They’re
            plain files in <code>~/.chief/playbooks</code>: you can edit them here or in any editor.
          </p>
          {app.playbooks.length === 0 ? (
            <p className="nav-empty">No playbooks yet. After a job goes well, Chief will offer to save how it was done, or you can ask it: “save that as a playbook”.</p>
          ) : (
            <div className="pb-layout">
              <div className="pb-list">
                {app.playbooks.map((p) => (
                  <button key={p.slug} className={`pb-item ${p.slug === open ? 'on' : ''}`} onClick={() => setOpen(p.slug)}>
                    <b>
                      {p.name}
                      {p.review && <small className={`pb-flag pb-flag-${p.review.kind}`}>{p.review.kind === 'unused' ? 'Not used lately' : 'Needs a look'}</small>}
                    </b>
                    <span>{p.useWhen || p.description}</span>
                    <small>
                      {p.uses ? `Used ${p.uses}×${p.lastUsed ? `, last ${when(p.lastUsed)}` : ''}` : 'Not used yet'} · updated {when(p.updatedAt)}
                    </small>
                  </button>
                ))}
              </div>
              {info && (
                <div className="pb-view">
                  <div className="pb-head">
                    <BookOpen size={15} />
                    <b className="grow">{info.name}</b>
                    {draft === null ? (
                      <>
                        <MakeSkillButton app={app} slug={info.slug} onError={setErr} />
                        <button className="btn ghost small" onClick={() => setDraft(text)}>
                          <Pencil size={12} /> Edit
                        </button>
                        <button className="icon-btn ghost" title="Delete" onClick={remove}>
                          <Trash2 size={14} />
                        </button>
                      </>
                    ) : (
                      <>
                        <button className="btn small" onClick={save}>
                          Save
                        </button>
                        <button className="btn ghost small" onClick={() => setDraft(null)}>
                          Cancel
                        </button>
                      </>
                    )}
                  </div>
                  {info.description && <p className="pb-desc">{info.description}</p>}
                  {info.review && draft === null && (
                    <div className={`pb-review pb-review-${info.review.kind}`}>
                      <span className="grow">
                        {info.review.kind === 'problem' ? 'This playbook ' : 'This playbook was '}
                        {info.review.text}.{info.review.kind !== 'unused' && ' Read it over, then edit it or ask Chief to update it.'}
                      </span>
                      <button
                        className="btn small"
                        title={info.review.kind === 'unused' ? 'Keep it: mark it as looked over' : 'Its steps are still right'}
                        onClick={() => api('POST', `/playbooks/${info.slug}/reviewed`, {}).catch((e) => setErr(e.message))}
                      >
                        {info.review.kind === 'unused' ? 'Keep it' : 'Looks fine'}
                      </button>
                    </div>
                  )}
                  {err && <p className="pb-err">{err}</p>}
                  {draft === null ? <MD text={body} /> : <textarea className="pb-edit" value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} />}
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </>
  );
}
