import { Bot, CalendarDays, Clock, Coins, Cpu, Folder, Mail, Split, Wrench, X } from 'lucide-react';
import type { Agent, AppState, Task } from '../shared/types';
import { fmtDuration, fmtTokens, modelLabel } from '../shared/describe';
import { api, useNow } from './store';
import { ProviderMark, StatusPill, TaskIcon } from './bits';
import { Upcoming, dueLabel } from './Upcoming';
import { Approvals } from './Approvals';

const order: Record<Agent['status'], number> = { running: 0, queued: 1, failed: 2, stopped: 3, done: 4 };

export function Mission({
  app,
  projectId,
  onProject,
  onOpenAgent,
  activeAgent,
}: {
  app: AppState;
  projectId: string | null;
  onProject: (id: string | null) => void;
  onOpenAgent: (id: string) => void;
  activeAgent: string | null;
}) {
  const project = app.projects.find((p) => p.id === projectId);
  const all = app.agents.filter((a) => a.role === 'worker');
  const agents = all
    .filter((a) => !projectId || a.projectId === projectId)
    .sort((a, b) => order[a.status] - order[b.status] || b.updatedAt - a.updatedAt);
  const tasks = app.tasks.filter((t) => !projectId || t.projectId === projectId);
  const running = agents.filter((a) => a.status === 'running').length;
  const queued = agents.filter((a) => a.status === 'queued').length;
  const now = useNow(running > 0);

  const projects = projectId ? app.projects.filter((p) => p.id === projectId) : app.projects.filter((p) => tasks.some((t) => t.projectId === p.id));

  return (
    <aside className="mission">
      <header className="mission-head">
        <div className="mission-title">
          <h2>{project ? project.name : 'Mission control'}</h2>
          {project && (
            <button className="icon-btn ghost" title="Show everything" onClick={() => onProject(null)}>
              <X size={15} />
            </button>
          )}
        </div>
        {project ? (
          <>
            {project.description && <p className="mission-desc">{project.description}</p>}
            <p className="mission-path" title={project.path}>
              <Folder size={12} /> {project.path.replace(/^\/Users\/[^/]+/, '~')}
            </p>
          </>
        ) : (
          <p className="mission-desc">Every agent and task across your projects.</p>
        )}
        <div className="stats">
          <Stat n={running} label="Working" tone={running ? 'running' : ''} />
          <Stat n={queued} label="Queued" />
          <Stat n={agents.filter((a) => a.status === 'done').length} label="Done" />
          <Stat n={tasks.filter((t) => t.status === 'done').length} of={tasks.length} label="Tasks" />
        </div>
      </header>

      <div className="mission-scroll">
        <Approvals app={app} projectId={projectId} onOpenAgent={onOpenAgent} />
        <Upcoming app={app} projectId={projectId} onProject={onProject} />

        <section>
          <h3>Agents</h3>
          {agents.length === 0 ? (
            <div className="empty">
              <Bot size={20} />
              <p>No agents yet. When Chief delegates work, each agent shows up here with what it’s doing live.</p>
            </div>
          ) : (
            agents.map((a) => (
              <AgentCard
                key={a.id}
                agent={a}
                now={now}
                active={a.id === activeAgent}
                project={projectId ? undefined : app.projects.find((p) => p.id === a.projectId)?.name}
                task={app.tasks.find((t) => t.id === a.taskId)}
                onOpen={() => onOpenAgent(a.id)}
              />
            ))
          )}
        </section>

        {tasks.length > 0 && (
          <section>
            <h3>Plan</h3>
            {projects.map((p) => (
              <div key={p.id} className="plan">
                {!projectId && (
                  <button className="plan-project" onClick={() => onProject(p.id)}>
                    {p.name}
                  </button>
                )}
                {tasks
                  .filter((t) => t.projectId === p.id)
                  .map((t) => {
                    const owner = all.filter((a) => a.taskId === t.id).sort((a, b) => b.updatedAt - a.updatedAt)[0];
                    return (
                      <div key={t.id} className={`task task-${t.status}`}>
                        <button
                          className="task-check"
                          title={t.status === 'done' ? 'Mark as not done' : 'Mark as done'}
                          onClick={() => api('POST', `/tasks/${t.id}`, { status: t.status === 'done' ? 'todo' : 'done' })}
                        >
                          <TaskIcon status={t.status} />
                        </button>
                        <div className="task-body">
                          <span className="task-title">{t.title}</span>
                          {t.due && t.status !== 'done' && (
                            <span className={`task-due due-${dueLabel(t.due).tone}`}>{dueLabel(t.due).text}</span>
                          )}
                          {t.notes && <span className="task-notes">{t.notes}</span>}
                        </div>
                        {owner && (
                          <button className="task-owner" onClick={() => onOpenAgent(owner.id)} title={`Open ${owner.name}`}>
                            <ProviderMark provider={owner.provider} />
                            {owner.name}
                          </button>
                        )}
                      </div>
                    );
                  })}
              </div>
            ))}
          </section>
        )}
      </div>
    </aside>
  );
}

function Stat({ n, of, label, tone = '' }: { n: number; of?: number; label: string; tone?: string }) {
  return (
    <div className={`stat ${tone}`}>
      <b>
        {n}
        {of != null && <small>/{of}</small>}
      </b>
      <span>{label}</span>
    </div>
  );
}

function AgentCard({
  agent: a,
  now,
  active,
  project,
  task,
  onOpen,
}: {
  agent: Agent;
  now: number;
  active: boolean;
  project?: string;
  task?: Task;
  onOpen: () => void;
}) {
  const done = a.todos.filter((t) => t.status === 'completed').length;
  const elapsed = a.startedAt ? (a.endedAt ?? now) - a.startedAt : 0;
  const subs = a.subagents.filter((s) => !s.done);
  const line =
    a.status === 'running' || a.status === 'queued'
      ? a.activity
      : a.status === 'failed'
        ? a.error
        : a.status === 'stopped'
          ? a.error || 'Stopped before finishing'
          : a.result.replace(/[#*`>_]/g, '').replace(/\s+/g, ' ').trim();

  return (
    <button className={`agent agent-${a.status} ${active ? 'active' : ''}`} onClick={onOpen}>
      <div className="agent-top">
        <ProviderMark provider={a.provider} />
        <span className="agent-name">{a.name}</span>
        <StatusPill status={a.status} />
      </div>
      {(project || task) && (
        <div className="agent-ctx">
          {project}
          {project && task && ' · '}
          {task?.title}
        </div>
      )}
      {line && <div className={`agent-line ${a.status === 'running' ? 'shimmer' : ''}`}>{line}</div>}
      {a.todos.length > 0 && (
        <div className="progress" title={`${done} of ${a.todos.length} steps`}>
          <div>
            <i style={{ width: `${(done / a.todos.length) * 100}%` }} />
          </div>
          <span>
            {done}/{a.todos.length}
          </span>
        </div>
      )}
      {subs.length > 0 && (
        <div className="subs">
          {subs.map((s) => (
            <span key={s.id}>
              <Split size={11} /> {s.label}
            </span>
          ))}
        </div>
      )}
      <div className="agent-meta">
        <span className="agent-model" title={a.activeModel || a.model || 'The provider’s default model'}>
          <Cpu size={11} /> {modelLabel(a)}
        </span>
        {a.access?.map((x) => (
          <span
            key={x}
            className="agent-access"
            title={
              { email: 'Can read your Gmail and save drafts', calendar: 'Can read your Google Calendar', send_email: 'Can send email from your Gmail, each one after your OK', edit_calendar: 'Can change your calendar, each change after your OK' }[x]
            }
          >
            {x.includes('email') ? <Mail size={11} /> : <CalendarDays size={11} />} {{ email: 'Gmail', calendar: 'Calendar', send_email: 'Gmail · send', edit_calendar: 'Calendar · edit' }[x]}
          </span>
        ))}
        {a.startedAt && (
          <span>
            <Clock size={11} /> {fmtDuration(elapsed)}
          </span>
        )}
        <span>
          <Wrench size={11} /> {a.toolCalls}
        </span>
        {a.tokensIn + a.tokensOut > 0 && (
          <span>
            <Coins size={11} /> {fmtTokens(a.tokensIn + a.tokensOut)}
          </span>
        )}
      </div>
    </button>
  );
}
