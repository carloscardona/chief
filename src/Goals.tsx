import { useEffect, useState } from 'react';
import { Check, Pause, Play, RefreshCw, Square, Trash2, X } from 'lucide-react';
import type { AppState, Goal } from '../shared/types';
import { DAY_NAMES, fmtValue, goalTotals, isMet, kindOf, pace, targetText, totalsText, trendText, weekOf } from '../shared/goals';
import { api } from './store';

const day = (t?: number) => (t ? new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '');
const STATUS: Record<Goal['status'], string> = { active: 'Active', paused: 'Paused', met: 'Met', stopped: 'Stopped' };

/** Goals: outcomes Chief owns. Here you see where each stands and approve its plan for the week. */
export function GoalsModal({ app, onClose }: { app: AppState; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const goals = [...(app.goals ?? [])].sort((a, b) => order(a) - order(b) || b.updatedAt - a.updatedAt);

  return (
    <>
      <div className="scrim strong" onClick={onClose} />
      <section className="modal goals" role="dialog" aria-label="Goals">
        <header>
          <h2>Goals</h2>
          <button className="icon-btn ghost" onClick={onClose} aria-label="Close">
            <X size={17} />
          </button>
        </header>
        <div className="modal-body">
          <p className="hint">
            Outcomes Chief owns over weeks. It reads each one’s number every day, drafts a plan for the week, and starts work only after you approve the plan, within the goal’s budget.
          </p>
          {goals.length === 0 ? (
            <p className="nav-empty">No goals yet. Tell Chief an outcome you want to keep moving, like “keep my inbox under 20” or “get the newsletter to 5,000 subscribers”.</p>
          ) : (
            <div className="goal-list">
              {goals.map((g) => (
                <GoalCard key={g.id} app={app} g={g} />
              ))}
            </div>
          )}
        </div>
      </section>
    </>
  );
}

/** Goals waiting for you first, then active, then the rest. */
const order = (g: Goal) => (g.plan?.status === 'draft' && g.plan.week === weekOf(Date.now()) ? 0 : g.status === 'active' ? 1 : g.status === 'paused' ? 2 : 3);

function GoalCard({ app, g }: { app: AppState; g: Goal }) {
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const pc = pace(g);
  // A number that restarts shows this week's or month's value, not last period's.
  const now = pc ? pc.value : g.readings.at(-1)?.value;
  const kind = kindOf(g) === 'keep' ? `Keep it there${g.resets ? ` · restarts each ${g.resets}` : ''}` : 'Reach it once';
  const project = app.projects.find((p) => p.id === g.projectId);
  const plan = g.plan && g.plan.week === weekOf(Date.now()) ? g.plan : undefined;
  const act = async (action: string) => {
    setBusy(action);
    setErr('');
    try {
      await api('POST', `/goals/${g.id}`, { action });
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy('');
    }
  };
  const remove = () => confirm(`Delete the goal “${g.title}” and its history? To stop working on it but keep the history, use Stop.`) && api('DELETE', `/goals/${g.id}`);

  return (
    <article className={`goal-card goal-${g.status}`}>
      <div className="goal-head">
        <div className="grow">
          <b>{g.title}</b>
          <small>
            {g.measure.what}
            {project ? ` · ${project.name}` : ''} · {kind}
          </small>
        </div>
        <span className={`goal-status goal-status-${g.status}`}>{STATUS[g.status]}</span>
      </div>

      <div className="goal-numbers">
        <div>
          <span className={`goal-now ${now != null && isMet(g, now) ? 'met' : ''}`}>{now != null ? fmtValue(now, g.measure.unit) : '–'}</span>
          <small>
            target {targetText(g)} · {trendText(g)}
          </small>
        </div>
        <Spark g={g} />
      </div>
      {g.lastProblem && <p className="goal-problem">Couldn’t read it: {g.lastProblem}</p>}

      <div className="goal-plan">
        <div className="goal-plan-head">
          <b>This week’s plan</b>
          {plan && <small>{plan.status === 'draft' ? `Proposed ${day(plan.proposedAt)}, waiting for you` : `${plan.status === 'approved' ? 'Approved' : 'Declined'} ${day(plan.decidedAt)}`}</small>}
        </div>
        {plan ? (
          <ol>
            {plan.steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
        ) : (
          <p className="muted">{g.status === 'active' ? `Chief drafts it on ${DAY_NAMES[g.planDay]}.` : 'No plan while the goal isn’t active.'}</p>
        )}
        {plan?.status === 'draft' && (
          <div className="goal-actions">
            <button className="btn primary" disabled={!!busy} onClick={() => act('approve-plan')}>
              <Check size={14} /> Approve
            </button>
            <button className="btn" disabled={!!busy} onClick={() => act('decline-plan')}>
              Decline
            </button>
          </div>
        )}
      </div>

      <div className="goal-foot">
        <small className="grow">
          {g.week.jobs} of {g.budget.jobsPerWeek} jobs this week · {g.budget.usdPerWeek ? `$${g.week.usd.toFixed(2)} of $${g.budget.usdPerWeek} on paid models` : 'no paid models'}
        </small>
        {g.measure.source.kind !== 'manual' && g.status === 'active' && (
          <button className="icon-btn ghost" title="Read the number now" disabled={!!busy} onClick={() => act('read-now')}>
            <RefreshCw size={14} />
          </button>
        )}
        {g.status === 'active' ? (
          <button className="icon-btn ghost" title="Pause: no readings, plans or jobs" disabled={!!busy} onClick={() => act('pause')}>
            <Pause size={14} />
          </button>
        ) : (
          <button className="icon-btn ghost" title="Resume" disabled={!!busy} onClick={() => act('resume')}>
            <Play size={14} />
          </button>
        )}
        {g.status !== 'stopped' && (
          <button className="icon-btn ghost" title="Stop: keep the history, start no more work" disabled={!!busy} onClick={() => act('stop')}>
            <Square size={13} />
          </button>
        )}
        <button className="icon-btn ghost" title="Delete the goal and its history" onClick={remove}>
          <Trash2 size={14} />
        </button>
      </div>
      <small className="goal-totals">{totalsText(goalTotals(g, app.outcomes, app.agents))}</small>
      {err && <p className="goal-problem">{err}</p>}
    </article>
  );
}

/** The last readings as a small line, with the target as a dashed line. */
function Spark({ g }: { g: Goal }) {
  const pts = g.readings.slice(-30);
  if (pts.length < 2) return null;
  const W = 120,
    H = 36,
    pad = 3;
  const vals = [...pts.map((r) => r.value), g.target.value];
  const lo = Math.min(...vals),
    hi = Math.max(...vals);
  const y = (v: number) => (hi === lo ? H / 2 : pad + (1 - (v - lo) / (hi - lo)) * (H - 2 * pad));
  const x = (i: number) => pad + (i / (pts.length - 1)) * (W - 2 * pad);
  return (
    <svg className="goal-spark" viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={`Last ${pts.length} readings`}>
      <line x1={pad} x2={W - pad} y1={y(g.target.value)} y2={y(g.target.value)} className="target" />
      <polyline points={pts.map((r, i) => `${x(i)},${y(r.value)}`).join(' ')} className="line" />
    </svg>
  );
}
