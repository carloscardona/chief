import { Check } from 'lucide-react';

type Change<S> = { key: string; section: S; text: string };

/** Settings' footer: what's waiting to be saved (with Save and Discard), or, with nothing waiting,
 *  how this section saves. Sections whose controls save right away say so. */
export function SettingsFooter<S>({
  changes,
  saveError,
  saved,
  instant,
  saving,
  onOpen,
  onDiscard,
  onSave,
}: {
  changes: Change<S>[];
  saveError: string;
  saved: string;
  instant: boolean;
  saving: boolean;
  onOpen: (s: S) => void;
  onDiscard: () => void;
  onSave: () => void;
}) {
  const n = changes.length;
  return (
    <footer className={`settings-foot ${n ? 'dirty' : ''}`}>
      <div className="grow settings-changes">
        {saveError ? (
          <span className="err">{saveError}</span>
        ) : n ? (
          <>
            <b>
              {n} unsaved change{n === 1 ? '' : 's'}
            </b>
            <ul>
              {changes.map((c) => (
                <li key={c.key}>
                  <button className="linkish" onClick={() => onOpen(c.section)}>
                    {c.text}
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <span className="muted">
            {saved ||
              (instant ? (
                <span className="instant">
                  <Check size={13} /> Changes in this section are saved as you make them.
                </span>
              ) : (
                'Change something above, then press Save. Nothing is changed until then.'
              ))}
          </span>
        )}
      </div>
      {/* Save and Discard only when there's something to save or discard. */}
      {n > 0 && (
        <>
          <button className="btn ghost" disabled={saving} onClick={onDiscard} title="Undo the changes listed here; nothing is saved">
            Discard changes
          </button>
          <button className="btn primary" disabled={saving} onClick={onSave}>
            {saving ? 'Saving…' : `Save ${n} change${n === 1 ? '' : 's'}`}
          </button>
        </>
      )}
    </footer>
  );
}
