import { useEffect, useState } from 'react';
import type { Agent, AppState, Settings } from '../shared/types';
import { api } from './store';
import { Field, Seg } from './bits';

type Past = Settings['pastJobs'];

/** What Settings' Save will change, in words. */
export function pastJobsChanges(v: Past | undefined, was: Past | undefined): string[] {
  const out: string[] = [];
  if (v?.on !== was?.on) out.push(`Remember past jobs: ${v?.on ? 'on' : 'off'}`);
  if (v?.keep !== was?.keep) out.push(`Past jobs kept: ${was?.keep} → ${v?.keep}`);
  return out;
}

/** Settings › Memory: the log of past jobs (server/jobLog.ts). Changes wait for Settings' Save;
 *  "Forget all" happens at once, after a confirm. */
export function PastJobsSettings({ app, value, onChange }: { app: AppState; value?: Past; onChange: (v: Past) => void }) {
  const v: Past = value ?? { on: true, keep: 2000 };
  const [info, setInfo] = useState<{ count: number; oldest: number | null } | null>(null);
  const [keep, setKeep] = useState(String(v.keep));
  const [error, setError] = useState('');
  const load = () =>
    fetch('/api/jobs')
      .then((r) => r.json())
      .then(setInfo)
      .catch(() => {});
  useEffect(() => {
    load();
  }, [app.settings.pastJobs?.on, app.settings.pastJobs?.keep, app.agents.length]);
  useEffect(() => setKeep(String(v.keep)), [v.keep]);
  const save = (patch: Partial<Past>) => onChange({ ...v, ...patch });
  const forgetAll = () =>
    confirm('Forget every past job in the log? The jobs still in your list stay there.') &&
    api('DELETE', '/jobs')
      .then(load)
      .catch((e) => setError(String(e?.message ?? e)));

  return (
    <>
      <h3>Past jobs</h3>
      <p className="hint">
        Chief keeps what each job was asked and what it reported, on this Mac, after the job is cleared from your list. It searches them when you ask about earlier work, and a new job gets up to 3
        similar earlier ones in its brief. Jobs a bot started aren’t kept, and card numbers, keys and passwords are hidden first.
      </p>
      <Field label="Remember past jobs">
        <Seg
          value={v.on ? 'on' : 'off'}
          onChange={(x) => save({ on: x === 'on' })}
          options={[
            ['on', 'On'],
            ['off', 'Off'],
          ]}
        />
      </Field>
      <Field label="Keep at most">
        <input
          type="number"
          min={50}
          max={10000}
          value={keep}
          onChange={(e) => {
            setKeep(e.target.value);
            if (Number(e.target.value) >= 50) save({ keep: Math.min(10_000, Math.round(Number(e.target.value))) });
          }}
        />
      </Field>
      <p className="hint">
        {info
          ? info.count
            ? `${info.count} job${info.count === 1 ? '' : 's'} kept, since ${new Date(info.oldest!).toLocaleDateString()}. Older than a year are dropped.`
            : 'No past jobs kept yet.'
          : ''}{' '}
        {!!info?.count && (
          <button className="link" onClick={forgetAll}>
            Forget all
          </button>
        )}
      </p>
      {error && <p className="hint sk-error">{error}</p>}
    </>
  );
}

/** In a worker's drawer: keep this job in the log of past jobs, or not. */
export function RememberJob({ agent, app }: { agent: Agent; app: AppState }) {
  if (agent.role !== 'worker' || agent.quick || agent.botMessageIds?.length || !app.settings.pastJobs?.on) return null;
  const on = !agent.noRecall;
  return (
    <label className="remember-job" title="Whether Chief keeps this job’s brief and report in its log of past jobs">
      <input type="checkbox" checked={on} onChange={() => api('POST', `/agents/${agent.id}/recall`, { remember: !on })} /> Remember this job
    </label>
  );
}
