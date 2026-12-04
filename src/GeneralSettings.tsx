import { useState } from 'react';
import type { AppState, Settings } from '../shared/types';
import { api } from './store';
import { Field, Seg } from './bits';
import { UpdateSettings } from './UpdateSettings';
import { ResetChief } from './ResetChief';
import { RemoveChief } from './RemoveChief';

const NOTIFY: { id: Settings['notifications']; title: string; body: string }[] = [
  { id: 'scheduled', title: 'Scheduled', body: 'Reminders, and what Chief reports after a scheduled run or follow-up.' },
  { id: 'all', title: 'Everything', body: 'Also whenever Chief reports on agents that finished.' },
  { id: 'off', title: 'Off', body: 'Only in this window.' },
];

const CHECKINS = [
  ['off', 'Off', 'No check-ins. You can still ask: /checkin.'],
  ['morning', 'Every morning', 'One look-over a day.'],
  ['twice', 'Morning and evening', 'A second one at the end of the day.'],
] as const;

const when = (t: number) => new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });

/** Settings › General: how Chief keeps in touch (check-ins, notifications, quiet hours), updates,
 *  and removing it. */
export function GeneralSettings({ app, s, save }: { app: AppState; s: Settings; save: (p: Partial<Settings>) => void }) {
  const [checkNote, setCheckNote] = useState('');
  const setCheckins = (patch: Partial<Settings['checkins']>) => save({ checkins: { ...s.checkins, ...patch } });
  const last = app.checkins[app.checkins.length - 1];
  return (
    <>
      <h3>Check-ins</h3>
      <p className="hint">
        Chief looks over everything (goals, deadlines, stalled or failed work, steps waiting for your OK, today’s schedule) and tells you what needs you. The look-over itself costs nothing; Chief only
        gets involved, and only messages you, when it finds something.
      </p>
      <div className="choices">
        {CHECKINS.map(([id, title, body]) => (
          <button key={id} className={`choice ${s.checkins.mode === id ? 'on' : ''}`} onClick={() => setCheckins({ mode: id })}>
            <b>{title}</b>
            <span>{body}</span>
          </button>
        ))}
      </div>
      {s.checkins.mode !== 'off' && (
        <div className="grid2">
          <Field label="Morning check-in">
            <input type="time" value={s.checkins.morning} onChange={(e) => e.target.value && setCheckins({ morning: e.target.value })} />
          </Field>
          {s.checkins.mode === 'twice' && (
            <Field label="Evening check-in">
              <input type="time" value={s.checkins.evening} onChange={(e) => e.target.value && setCheckins({ evening: e.target.value })} />
            </Field>
          )}
        </div>
      )}
      <label className="connector checkin-allclear">
        <input type="checkbox" checked={s.checkins.allClear} onChange={(e) => setCheckins({ allClear: e.target.checked })} />
        <span className="grow">
          <b>Tell me when all is clear too</b>
          <small>Otherwise a check-in with nothing to report stays quiet.</small>
        </span>
      </label>
      <div className="checkin-status">
        <span className="grow muted">
          {last ? `Last: ${when(last.at)}, ${last.summary}` : 'No check-ins yet.'}
          {app.nextCheckin ? ` Next: ${when(app.nextCheckin)}.` : ''}
        </span>
        <button
          className="btn ghost small"
          onClick={async () => {
            setCheckNote('…');
            const r: any = await api('POST', '/checkin', {});
            setCheckNote(r.woke ? 'Chief is looking into it; its note will appear in the chat.' : r.summary);
          }}
        >
          Check in now
        </button>
      </div>
      {checkNote && <p className="hint">{checkNote}</p>}

      <h3>Desktop notifications</h3>
      <div className="choices">
        {NOTIFY.map((n) => (
          <button key={n.id} className={`choice ${s.notifications === n.id ? 'on' : ''}`} onClick={() => save({ notifications: n.id })}>
            <b>{n.title}</b>
            <span>{n.body}</span>
          </button>
        ))}
      </div>
      <p className="hint">Notifications on your phone are under Phone.</p>

      <h3>Quiet hours</h3>
      <p className="hint">
        During quiet hours, notifications on this Mac, your phone and your bot wait, and arrive as one summary when they end. Reminders you set for a time still go off.
        {s.quietHours.approvals === 'hold' && ' Held approvals can time out before morning (Safety sets how long they wait), and the agent then skips that step.'}
      </p>
      <div className="quiet-row">
        <label className="n8n-switch">
          <input type="checkbox" checked={s.quietHours.on} onChange={(e) => save({ quietHours: { ...s.quietHours, on: e.target.checked } })} />
          <span>From</span>
        </label>
        <input type="time" value={s.quietHours.from} disabled={!s.quietHours.on} onChange={(e) => save({ quietHours: { ...s.quietHours, from: e.target.value } })} />
        <span>to</span>
        <input type="time" value={s.quietHours.to} disabled={!s.quietHours.on} onChange={(e) => save({ quietHours: { ...s.quietHours, to: e.target.value } })} />
      </div>
      <Field label="Steps waiting for your OK during quiet hours">
        <Seg
          value={s.quietHours.approvals}
          onChange={(v) => save({ quietHours: { ...s.quietHours, approvals: v as 'through' | 'hold' } })}
          options={[
            ['through', 'Still notify me'],
            ['hold', 'Wait until morning'],
          ]}
        />
      </Field>

      <UpdateSettings app={app} s={s} save={save} />
      <ResetChief />
      <RemoveChief />
    </>
  );
}
