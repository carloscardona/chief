import { Check } from 'lucide-react';

/** Settings' footer. Every change saves itself, so this only says what happened: saving, what was
 *  saved, or why a change was refused (and has been put back). */
export function SettingsFooter({ saving, saved, error }: { saving: boolean; saved: string; error: string }) {
  return (
    <footer className="settings-foot">
      <div className="grow settings-changes" role="status" aria-live="polite">
        {error ? (
          <span className="err">{/^not /i.test(error) ? error : `Not changed: ${error}`}</span>
        ) : saving ? (
          <span className="muted">Saving…</span>
        ) : saved ? (
          <span className="instant">
            <Check size={13} /> {saved}
          </span>
        ) : (
          <span className="muted">Changes save as you make them.</span>
        )}
      </div>
    </footer>
  );
}
