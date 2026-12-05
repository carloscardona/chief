import { useState } from 'react';
import { ChevronRight, Download, Eye, FileMinus, FilePen, FilePlus, Redo2, TriangleAlert, Undo2 } from 'lucide-react';
import type { Agent } from '../shared/types';
import { api } from './store';
import { fileUrl, openPreview } from './bits';
import { previewKind } from '../shared/preview';

const ICON = { added: FilePlus, modified: FilePen, deleted: FileMinus };

/** What an agent changed in its folder, with undo. */
export function Edits({ agent }: { agent: Agent }) {
  const ed = agent.edits;
  const [open, setOpen] = useState(false);
  const [diff, setDiff] = useState<{ file: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const live = agent.status === 'running' || agent.status === 'queued';

  if (!ed) return null;
  if (ed.noGit) return <NoGitNote />;
  if (ed.error) return <p className="edits-note warn">{ed.error.replace(/\n[\s\S]*/, '')}</p>;
  if (!ed.files.length) return live ? null : <p className="edits-note">No files changed.</p>;

  const n = ed.files.length;
  const show = async (file: string) => {
    if (diff?.file === file) return setDiff(null);
    try {
      const r = await fetch(`/api/agents/${agent.id}/diff?file=${encodeURIComponent(file)}`).then((r) => r.json());
      setDiff({ file, text: r.diff ?? r.error ?? '' });
    } catch (e: any) {
      setDiff({ file, text: e.message });
    }
  };

  const undo = async () => {
    const warn = ed.overlap ? '\n\nAnother agent was working in the same folder at the same time, so some of these changes may be its work.' : '';
    if (!confirm(`Put ${n} file${n === 1 ? '' : 's'} back the way they were before ${agent.name} started? Files it created are deleted.${warn}\n\nYou can redo this afterwards.`)) return;
    setBusy(true);
    setMsg('');
    try {
      const r = await api('POST', `/agents/${agent.id}/undo`);
      setMsg(
        r.changedSince?.length
          ? `Undone. ${r.changedSince.length} of these file${r.changedSince.length === 1 ? ' had' : 's had'} been changed again since the agent finished; those later edits were undone too (redo brings them back).`
          : `Undone: ${r.restored} file${r.restored === 1 ? '' : 's'} restored.`,
      );
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  };

  const redo = async () => {
    setBusy(true);
    setMsg('');
    try {
      await api('POST', `/agents/${agent.id}/redo`);
      setMsg('Changes put back.');
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`edits ${ed.undone ? 'undone' : ''}`}>
      <div className="edits-bar">
        <button className="edits-toggle" onClick={() => setOpen(!open)}>
          <ChevronRight size={13} className={`chev ${open ? 'open' : ''}`} />
          <b>
            {n} file{n === 1 ? '' : 's'} changed
          </b>
          {ed.undone && <span className="edits-tag">undone</span>}
          {ed.overlap && !ed.undone && (
            <span className="edits-tag warn" title="Another agent worked in this folder at the same time; the list may include its changes.">
              <TriangleAlert size={11} /> shared folder
            </span>
          )}
        </button>
        {!live &&
          (ed.undone ? (
            <button className="btn ghost small" disabled={busy} onClick={redo}>
              <Redo2 size={12} /> Redo
            </button>
          ) : (
            <button className="btn small" disabled={busy} onClick={undo} title="Restore these files to how they were before this agent started">
              <Undo2 size={12} /> Undo changes
            </button>
          ))}
      </div>
      {msg && <p className="edits-note">{msg}</p>}
      {open && (
        <ul className="edits-list">
          {ed.files.map((f) => {
            const Icon = ICON[f.status];
            return (
              <li key={f.path}>
                <div className="edit-row">
                  <button className={`edit-file ${f.status}`} onClick={() => show(f.path)}>
                    <Icon size={13} />
                    <span>{f.path}</span>
                  </button>
                  {f.status !== 'deleted' && !ed.undone && previewKind(f.path) && (
                    <button className="icon-btn ghost" onClick={() => openPreview(`${agent.cwd.replace(/\/$/, '')}/${f.path}`)} title={`Read ${f.path}`}>
                      <Eye size={13} />
                    </button>
                  )}
                  {f.status !== 'deleted' && !ed.undone && (
                    <a className="icon-btn ghost" href={fileUrl(`${agent.cwd.replace(/\/$/, '')}/${f.path}`, true)} title={`Download ${f.path}`}>
                      <Download size={13} />
                    </a>
                  )}
                </div>
                {diff?.file === f.path && <pre className="diff">{colour(diff.text)}</pre>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function colour(text: string) {
  return text
    .split('\n')
    .filter((l) => !/^(diff --git|index |--- |\+\+\+ )/.test(l))
    .map((l, i) => (
      <span key={i} className={l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : l.startsWith('@@') ? 'hunk' : ''}>
        {l + '\n'}
      </span>
    ));
}

/** Undo needs git, which comes with Apple's command line tools. A fresh Mac doesn't have them. */
function NoGitNote() {
  const [note, setNote] = useState('');
  const install = async () => {
    try {
      const r = await api('POST', '/setup/terminal', { action: 'devtools-install' });
      setNote(r.error ?? (r.opened ? 'Follow the steps in the window that opens. Agents after that can be undone.' : `Run this in Terminal: ${r.command}`));
    } catch (e: any) {
      setNote(e.message);
    }
  };
  return (
    <p className="edits-note">
      Undo isn’t available for this agent: it needs Apple’s command line tools, which this Mac doesn’t have yet.{' '}
      {note || (
        <button className="btn ghost small" onClick={install}>
          Install them
        </button>
      )}
    </p>
  );
}
