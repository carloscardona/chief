import { inView } from './bits';
import { Bell, CalendarClock, Flag, Hourglass, Pause, Play, Trash2, Zap } from 'lucide-react';
import type { AppState, Schedule, Task } from '../shared/types';
import { describeRepeat, fmtWhen } from '../shared/describe';
import { api, useNow } from './store';
import { WatchRows } from './Watches';

type Row = { at: number; schedule?: Schedule; task?: Task };

/** Deadline label and how urgent it is. */
export function dueLabel(due: string, now = Date.now()): { text: string; tone: '' | 'soon' | 'late' } {
  const d = new Date(`${due}T00:00`);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const days = Math.round((d.getTime() - today.getTime()) / 86_400_000);
  const date = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  if (days < 0) return { text: `Overdue · ${date}`, tone: 'late' };
  if (days === 0) return { text: 'Due today', tone: 'soon' };
  if (days === 1) return { text: 'Due tomorrow', tone: 'soon' };
  if (days < 7) return { text: `Due ${d.toLocaleDateString([], { weekday: 'short' })}`, tone: '' };
  return { text: `Due ${date}`, tone: '' };
}

export function Upcoming({ app, projectId, onProject }: { app: AppState; projectId: string | null; onProject: (id: string) => void }) {
  const now = useNow(true, 30_000);
  const inScope = (pid?: string) => inView(pid, projectId);
  const rows: Row[] = [
    ...app.schedules.filter((s) => s.status !== 'done' && inScope(s.projectId)).map((s): Row => ({ at: s.nextRun, schedule: s })),
    ...app.tasks.filter((t) => t.due && t.status !== 'done' && inScope(t.projectId)).map((t): Row => ({ at: new Date(`${t.due}T23:59`).getTime(), task: t })),
  ].sort((a, b) => (a.schedule?.status === 'paused' ? 1 : 0) - (b.schedule?.status === 'paused' ? 1 : 0) || a.at - b.at);

  const watching = (app.watches ?? []).some((w) => inScope(w.projectId));
  if (!rows.length && !watching && projectId) return null;
  const projectLink = (id: string) => {
    const p = app.projects.find((x) => x.id === id);
    return p ? <ProjectLink name={p.name} onClick={() => onProject(p.id)} /> : null;
  };

  return (
    <section>
      <h3>Upcoming</h3>
      {rows.length === 0 ? (
        !watching && <p className="upcoming-empty">Nothing scheduled. Ask Chief to remind you of something, watch for an email or a price, or brief you every morning.</p>
      ) : (
        <div className="upcoming">
          {rows.map((r) => {
            const project = app.projects.find((p) => p.id === (r.schedule?.projectId ?? r.task?.projectId));
            const showProject = !projectId && project;
            if (r.task) {
              const due = dueLabel(r.task.due!, now);
              return (
                <div key={r.task.id} className={`up-row due-${due.tone}`}>
                  <Flag size={14} className="up-icon" />
                  <div className="up-body">
                    <span className="up-title">{r.task.title}</span>
                    <span className="up-sub">
                      <b className="up-when">{due.text}</b>
                      {showProject && <ProjectLink name={project.name} onClick={() => onProject(project.id)} />}
                    </span>
                  </div>
                </div>
              );
            }
            const s = r.schedule!;
            const paused = s.status === 'paused';
            const Icon = s.kind === 'reminder' ? Bell : s.origin === 'followup' ? Hourglass : CalendarClock;
            const kind = s.kind === 'reminder' ? 'Reminder' : s.origin === 'followup' ? 'Chief will check back' : 'Chief runs this';
            const repeat = describeRepeat(s.repeat, s.startAt);
            return (
              <div key={s.id} className={`up-row ${paused ? 'paused' : ''}`} title={`${kind}\n\n${s.text}`}>
                <Icon size={14} className="up-icon" />
                <div className="up-body">
                  <span className="up-title">{s.title}</span>
                  <span className="up-sub">
                    <b className="up-when">{paused ? 'Paused' : fmtWhen(s.nextRun, now)}</b>
                    {repeat !== 'once' && <span>{repeat}</span>}
                    {showProject && <ProjectLink name={project.name} onClick={() => onProject(project.id)} />}
                  </span>
                </div>
                <div className="up-actions">
                  <button className="icon-btn ghost" title={s.kind === 'reminder' ? 'Show it now' : 'Run it now'} onClick={() => api('POST', `/schedules/${s.id}`, { action: 'run' })}>
                    <Zap size={13} />
                  </button>
                  <button className="icon-btn ghost" title={paused ? 'Resume' : 'Pause'} onClick={() => api('POST', `/schedules/${s.id}`, { action: paused ? 'resume' : 'pause' })}>
                    {paused ? <Play size={13} /> : <Pause size={13} />}
                  </button>
                  <button className="icon-btn ghost" title="Delete" onClick={() => confirm(`Delete “${s.title}”?`) && api('DELETE', `/schedules/${s.id}`)}>
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <WatchRows app={app} projectId={projectId} now={now} projectLink={projectLink} />
    </section>
  );
}

function ProjectLink({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <button className="up-project" onClick={onClick}>
      {name}
    </button>
  );
}
