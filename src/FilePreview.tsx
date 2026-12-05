import { useEffect, useState } from 'react';
import { Check, Copy, Download, ExternalLink, X } from 'lucide-react';
import { previewKind, previewText, withoutComments } from '../shared/preview';
import { MD, fileUrl } from './bits';

type Loaded = { text: string; cut: boolean } | { error: string };

/** A file an agent made, shown inside Chief: Markdown formatted like a page, text as it is. Opened by
 *  any FileLink (bits.tsx); Save and "Open in browser" are there for the whole file. */
export function FilePreviewHost() {
  const [path, setPath] = useState<string | null>(null);
  useEffect(() => {
    const on = (e: Event) => setPath(String((e as CustomEvent).detail ?? '') || null);
    window.addEventListener('chief:preview', on);
    return () => window.removeEventListener('chief:preview', on);
  }, []);
  return path ? <FilePreview key={path} path={path} onClose={() => setPath(null)} /> : null;
}

function FilePreview({ path, onClose }: { path: string; onClose: () => void }) {
  const [got, setGot] = useState<Loaded | null>(null);
  const [copied, setCopied] = useState(false);
  const name = path.split('/').pop() ?? path;
  const kind = previewKind(path);
  useEffect(() => {
    fetch(fileUrl(path))
      .then(async (r) => (r.ok ? previewText(await r.text()) : { error: 'That file isn’t available. It may have been moved or deleted.' }))
      .catch(() => ({ error: 'Chief couldn’t load it.' }))
      .then(setGot);
  }, [path]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const copy = () => {
    if (!got || 'error' in got) return;
    navigator.clipboard?.writeText(got.text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <>
      <div className="scrim strong" onClick={onClose} />
      <section className="modal file-preview" role="dialog" aria-label={name}>
        <header>
          <h2 title={path}>{name}</h2>
          <div className="fp-actions">
            <button className="icon-btn ghost" onClick={copy} title="Copy the text" disabled={!got || 'error' in got}>
              {copied ? <Check size={15} /> : <Copy size={15} />}
            </button>
            <a className="icon-btn ghost" href={fileUrl(path, true)} title="Save a copy">
              <Download size={15} />
            </a>
            <a className="icon-btn ghost" href={fileUrl(path)} target="_blank" rel="noreferrer" title="Open in your browser">
              <ExternalLink size={15} />
            </a>
            <button className="icon-btn ghost" onClick={onClose} aria-label="Close">
              <X size={17} />
            </button>
          </div>
        </header>
        <div className="modal-body fp-body">
          {!got ? (
            <p className="hint">Loading…</p>
          ) : 'error' in got ? (
            <p className="hint">{got.error}</p>
          ) : (
            <>
              {kind === 'markdown' ? <MD text={withoutComments(got.text)} /> : <pre className="fp-text">{got.text}</pre>}
              {got.cut && <p className="hint">This is the start of a long file. Save it to see all of it.</p>}
            </>
          )}
        </div>
      </section>
    </>
  );
}
