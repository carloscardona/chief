import { useEffect, useState } from 'react';
import { Download, FolderOpen, RefreshCw } from 'lucide-react';
import type { Project } from '../shared/types';
import { fileUrl } from './bits';

type Item = { path: string; rel: string; size: number; at: number };

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

/** The project's newest files, to open or save (handy on the phone). Refreshes when agents finish. */
export function ProjectFiles({ project, agentsBusy }: { project: Project; agentsBusy: number }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [all, setAll] = useState(false);
  const load = () =>
    fetch(`/api/projects/${encodeURIComponent(project.id)}/files`)
      .then((r) => (r.ok ? r.json() : null))
      .then((r) => setItems(Array.isArray(r?.files) ? r.files : []))
      .catch(() => setItems([]));
  useEffect(() => {
    setAll(false);
    load();
  }, [project.id, agentsBusy]);

  if (!items?.length) return null;
  const shown = all ? items : items.slice(0, 8);
  return (
    <section className="project-files">
      <h3>
        <FolderOpen size={13} /> Files
        <button className="icon-btn ghost" title="Refresh" onClick={load}>
          <RefreshCw size={12} />
        </button>
      </h3>
      <ul>
        {shown.map((f) => (
          <li key={f.path}>
            <a className="pf-name" href={fileUrl(f.path)} target="_blank" rel="noreferrer" title={`Open ${f.rel}`}>
              {f.rel}
            </a>
            <span className="pf-meta">
              {size(f.size)} · {ago(f.at)}
            </span>
            <a className="icon-btn ghost" href={fileUrl(f.path, true)} title={`Download ${f.rel}`}>
              <Download size={13} />
            </a>
          </li>
        ))}
      </ul>
      {items.length > 8 && (
        <button className="btn ghost small" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      )}
    </section>
  );
}
