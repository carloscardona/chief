// Files in the chat: the ones being attached to the next message (📎, drop, paste) and the ones
// on sent messages. Uploads go to the conversation's uploads folder; Chief gets the paths.
import { useEffect, useRef, useState, type ClipboardEvent, type RefObject } from 'react';
import { FileText, X } from 'lucide-react';
import type { Attachment } from '../shared/types';
import { fmtSize } from '../shared/format';
import { upload } from './store';
import { fileUrl } from './bits';

export type Pending = { id: string; name: string; size: number; progress: number; preview?: string; done?: Attachment; error?: string };

/** The files attached to the message being written. Dropping files anywhere on the chat column
 *  (the <main> around `inside`) attaches them too. They belong to this conversation's folder, so
 *  switching conversation drops them. */
export function useAttachments(thread: string, limitMb: number, inside: RefObject<HTMLElement | null>) {
  const [files, setFiles] = useState<Pending[]>([]);
  const [dragging, setDragging] = useState(false);
  useEffect(() => setFiles([]), [thread]);

  const attach = (list: File[]) => {
    for (const file of list) {
      const id = Math.random().toString(36).slice(2);
      if (file.size > limitMb * 1024 * 1024) {
        setFiles((fs) => [...fs, { id, name: file.name, size: file.size, progress: 0, error: `Over the ${limitMb} MB limit (Settings › Safety)` }]);
        continue;
      }
      const set = (p: Partial<Pending>) => setFiles((fs) => fs.map((f) => (f.id === id ? { ...f, ...p } : f)));
      setFiles((fs) => [...fs, { id, name: file.name, size: file.size, progress: 0, preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined }]);
      upload(file, thread, (progress) => set({ progress }))
        .then((done) => set({ done, name: done.name, progress: 1 }))
        .catch((e) => set({ error: String(e?.message ?? e) }));
    }
  };
  // The drop listeners outlive renders; they always attach with the latest closure.
  const attachRef = useRef(attach);
  attachRef.current = attach;

  useEffect(() => {
    const zone = inside.current?.closest('main');
    if (!zone) return;
    const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files');
    let depth = 0;
    const on: Record<string, (e: DragEvent) => void> = {
      dragenter: (e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth++;
        setDragging(true);
      },
      dragover: (e) => hasFiles(e) && e.preventDefault(),
      dragleave: (e) => {
        if (hasFiles(e) && --depth <= 0) {
          depth = 0;
          setDragging(false);
        }
      },
      drop: (e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth = 0;
        setDragging(false);
        attachRef.current([...(e.dataTransfer?.files ?? [])]);
      },
    };
    for (const [k, fn] of Object.entries(on)) zone.addEventListener(k, fn as EventListener);
    return () => {
      for (const [k, fn] of Object.entries(on)) zone.removeEventListener(k, fn as EventListener);
    };
  }, [inside]);

  /** A pasted image (a screenshot) becomes a file named for when it was taken. Copied text that
   *  comes with a file (some apps add both) still pastes as text. */
  const onPaste = (e: ClipboardEvent) => {
    const pasted = [...e.clipboardData.files];
    if (!pasted.length) return;
    if (!e.clipboardData.getData('text/plain')) e.preventDefault();
    const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
    const ext = (f: File) => (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
    attach(pasted.map((f, i) => (/^image\.\w+$/i.test(f.name) || !f.name ? new File([f], `screenshot-${stamp}${pasted.length > 1 ? `-${i + 1}` : ''}.${ext(f)}`, { type: f.type }) : f)));
  };

  const remove = (id: string) =>
    setFiles((fs) => {
      const f = fs.find((x) => x.id === id);
      if (f?.preview) URL.revokeObjectURL(f.preview);
      return fs.filter((x) => x.id !== id);
    });

  return {
    files,
    dragging,
    attach,
    onPaste,
    remove,
    /** Files ready to send (uploaded). */
    ready: files.filter((f) => f.done).map((f) => f.done!),
    uploading: files.some((f) => !f.done && !f.error),
    /** Sending: take the list (to put back with `restore` if the message fails). */
    take: () => {
      const sent = files;
      setFiles([]);
      return sent;
    },
    restore: setFiles,
  };
}

/** The chips above the chat box: progress, size or what went wrong, and ✕. */
export function AttachList({ files, onRemove }: { files: Pending[]; onRemove: (id: string) => void }) {
  if (!files.length) return null;
  return (
    <div className="attach-list">
      {files.map((f) => (
        <span key={f.id} className={`attach-chip ${f.error ? 'err' : ''}`} title={f.error ?? f.name}>
          {f.preview ? <img src={f.preview} alt="" /> : <FileText size={14} />}
          <span className="attach-name">{f.name}</span>
          <span className="attach-meta">{f.error ? f.error : f.done ? fmtSize(f.size) : `${Math.round(f.progress * 100)}%`}</span>
          {!f.done && !f.error && <i className="attach-bar" style={{ width: `${f.progress * 100}%` }} />}
          <button className="attach-x" title="Remove" onClick={() => onRemove(f.id)}>
            <X size={12} />
          </button>
        </span>
      ))}
    </div>
  );
}

/** Files on a sent message. They open in a new tab (pages and SVGs download instead); ones the
 *  upload cleanup deleted (`removed`, from the server) show greyed out as "Removed". */
export function FileChips({ files, removed }: { files: Attachment[]; removed?: string[] }) {
  return (
    <span className="msg-files">
      {files.map((f) => (
        <FileChip key={f.path} f={f} gone={!!removed?.includes(f.path)} />
      ))}
    </span>
  );
}

function FileChip({ f, gone }: { f: Attachment; gone: boolean }) {
  // An image that won't load was deleted some other way.
  const [broken, setBroken] = useState(false);
  const image = /^image\/(png|jpe?g|gif|webp)$/.test(f.type);
  if (gone || broken)
    return (
      <span className="msg-file gone" title={`${f.path} was removed`}>
        <FileText size={14} />
        <span className="attach-name">{f.name}</span>
        <span className="attach-meta">Removed</span>
      </span>
    );
  const url = fileUrl(f.path);
  return (
    <a className={`msg-file ${image ? 'image' : ''}`} href={url} target="_blank" rel="noreferrer" title={f.path}>
      {image ? <img src={url} alt={f.name} loading="lazy" onError={() => setBroken(true)} /> : <FileText size={14} />}
      <span className="attach-name">{f.name}</span>
      <span className="attach-meta">{fmtSize(f.size)}</span>
    </a>
  );
}
