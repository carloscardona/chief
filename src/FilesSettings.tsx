import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { Settings } from '../shared/types';
import { fmtSize } from '../shared/format';
import { api } from './store';
import { Field, Seg } from './bits';

/** Settings › Safety › Files: how big an attached file may be, and cleaning up old uploads. */
export function FilesSettings({ s, save }: { s: Settings; save: (p: Partial<Settings>) => void }) {
  const [usage, setUsage] = useState<{ count: number; bytes: number } | null>(null);
  const [note, setNote] = useState('');
  const load = () =>
    fetch('/api/uploads-usage')
      .then((r) => (r.ok ? r.json() : null))
      .then((u) => u && typeof u.count === 'number' && setUsage(u))
      .catch(() => {});
  useEffect(() => {
    load();
  }, []);
  const clean = async (days: number) => {
    if (!confirm(`Delete files you or a bot attached more than ${days} days ago? They’re deleted for good, not moved to the Trash. Files agents made are never touched.`)) return;
    try {
      const r = await api('POST', '/uploads/clean', { days });
      setNote(r.deleted ? `Deleted ${r.deleted} file${r.deleted === 1 ? '' : 's'} (${fmtSize(r.bytes)}).` : 'Nothing that old.');
      load();
    } catch (e: any) {
      setNote(e.message);
    }
  };
  return (
    <>
      <h3>Files</h3>
      <Field label="Largest file you can attach">
        <Seg
          value={String(s.uploadLimitMb ?? 50)}
          onChange={(v) => save({ uploadLimitMb: Number(v) })}
          options={[
            ['10', '10 MB'],
            ['50', '50 MB'],
            ['200', '200 MB'],
            ['500', '500 MB'],
          ]}
        />
      </Field>
      <Field label="Keep attached files">
        <Seg
          value={String(s.uploadsKeepDays ?? 0)}
          onChange={(v) => save({ uploadsKeepDays: Number(v) })}
          options={[
            ['0', 'Forever'],
            ['90', '90 days'],
            ['30', '30 days'],
          ]}
        />
      </Field>
      <p className="hint">
        Files you or a bot attach are saved in the project’s uploads folder (or Chief’s, for the main chat). With 30 or 90 days, Chief deletes older ones once a day; anything an agent changed recently
        is kept, and files agents made are never touched.
        {usage ? ` Right now: ${usage.count} file${usage.count === 1 ? '' : 's'}, ${fmtSize(usage.bytes)}.` : ''}
      </p>
      {usage && usage.count > 0 && (
        <div>
          <button className="btn small" onClick={() => clean(s.uploadsKeepDays || 30)}>
            <Trash2 size={13} /> Delete uploads older than {s.uploadsKeepDays || 30} days now
          </button>
        </div>
      )}
      {note && <p className="hint">{note}</p>}
    </>
  );
}
