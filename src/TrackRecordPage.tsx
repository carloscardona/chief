import { useEffect } from 'react';
import { X } from 'lucide-react';
import type { AppState } from '../shared/types';
import { TrackRecord } from './TrackRecord';

/** Track record: is Chief getting better? The month's report card and how each model did on each
 *  kind of job. Something to look at, so it's a page of its own rather than a setting. */
export function TrackRecordModal({ app, onClose }: { app: AppState; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <>
      <div className="scrim strong" onClick={onClose} />
      <section className="modal track-page" role="dialog" aria-label="Track record">
        <header>
          <h2>Track record</h2>
          <button className="icon-btn ghost" onClick={onClose} aria-label="Close">
            <X size={17} />
          </button>
        </header>
        <div className="modal-body">
          <TrackRecord app={app} />
        </div>
      </section>
    </>
  );
}
