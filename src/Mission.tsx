import { useState } from 'react';
import { ArrowRightLeft, Bot, Zap, CalendarDays, Clock, Coins, Cpu, Folder, Gauge, Mail, MessageCircle, Sheet, Split, ThumbsDown, ThumbsUp, Trash2, Wrench, X } from 'lucide-react';
import { accessText } from '../shared/describe';
import type { Agent, AppState, ConnectorSummary, Outcome, Task } from '../shared/types';
import { fmtDuration, fmtTokens, modelLabel } from '../shared/describe';
import { api, useNow } from './store';
import { fmtUsd, summarize } from '../shared/spending';
import { HOSTED_IDS, isHostedId } from '../shared/hosted';
import { ERRANDS, ProviderMark, StatusPill, TaskIcon, finishedErrand, inView } from './bits';
import { Upcoming, dueLabel } from './Upcoming';
import { Approvals } from './Approvals';
import { NotebookSection, OpenFlags } from './Notebook';
import { ProjectFiles } from './ProjectFiles';
import { ProjectRun } from './ProjectRun';

const order: Record<Agent['status'], number> = { running: 0, queued: 1, failed: 2, stopped: 3, done: 4 };

const NAME: Record<string, string> = { claude: 'Claude', codex: 'Codex', local: 'Local', openrouter: 'OpenRouter', stav: 'Stav', mock: 'Mock' };

const fmtTime = (t: number) => {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(':00', '').replace(' ', '').toLowerCase();
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
};

/** A subscription that's out of usage, and where its work is going meanwhile. */
function Limits({ app }: { app: AppState }) {
  useNow(true, 30_000);
  const out = (['claude', 'codex', 'local', ...HOSTED_IDS, 'opencode'] as const).filter((p) => (app.limits?.[p]?.until ?? 0) > Date.now());
  if (!out.length) return null;
  const f = app.settings.fallback;
  return (
    <section className="limits">
      {out.map((p) => {
        const l = app.limits[p]!;
        const other = p === 'claude' ? 'codex' : 'claude';
        const otherOk = f !== 'off' && app.health[other].installed && app.health[other].loggedIn && !((app.limits[other]?.until ?? 0) > Date.now());
        const where =
          p === 'local' || p === 'opencode' || isHostedId(p)
            ? 'Agents on it wait until then.'
            : f === 'off'
              ? 'Its work waits until then (fallback is off in Settings).'
              : otherOk
                ? `New and interrupted work goes to ${NAME[other]} meanwhile.`
                : f === 'any'
                  ? 'Work goes to the local model meanwhile.'
                  : 'Its work waits until then.';
        return (
          <div key={p} className="limit-row">
            <Gauge size={14} />
            <div className="grow">
              <b>
                {NAME[p]} usage limit reached · {l.known ? 'resets' : 'tries again'} {fmtTime(l.until)}
              </b>
              <span>{where}</span>
            </div>
            <button className="btn ghost small" title="Forget the limit and start what was waiting" onClick={() => api('POST', `/limits/${p}/clear`)}>
              Try now
            </button>
          </div>
        );
      })}
    </section>
  );
}

export function Mission({
  app,
  projectId,
  onProject,
  onOpenAgent,
  activeAgent,
  onChat,
  resizer,
}: {
  app: AppState;
  projectId: string | null;
  onProject: (id: string | null) => void;
  onOpenAgent: (id: string) => void;
  activeAgent: string | null;
  /** Phone: show the Chief tab (on the project's conversation). */
  onChat: () => void;
  /** The handle on its left edge, to make it wider or narrower. */
  resizer?: React.ReactNode;
}) {
  const project = app.projects.find((p) => p.id === projectId);
  const all = app.agents.filter((a) => a.role === 'worker');
  const errands = projectId === ERRANDS;
  /** The open flag blocking a task, if any (from the project's notebook). */
  const flagOn = (taskId: string) => {
    const t = app.tasks.find((x) => x.id === taskId);
    return app.notebooks?.[t?.projectId ?? '']?.entries.find((e) => e.kind === 'flag' && e.status === 'open' && e.task === taskId);
  };
  const agents = all.filter((a) => inView(a.projectId, projectId)).sort((a, b) => order[a.status] - order[b.status] || b.updatedAt - a.updatedAt);
  const tasks = app.tasks.filter((t) => inView(t.projectId, projectId));
  const finished = errands ? agents.filter(finishedErrand) : [];
  const [clearing, setClearing] = useState(false);
  const clear = async () => {
    if (!confirm(`Clear ${finished.length} finished errand${finished.length === 1 ? '' : 's'}? They and their transcripts are removed from Chief. Files they wrote stay in the scratch folder.`))
      return;
    setClearing(true);
    try {
      await api('POST', '/agents/clear-errands', {});
    } catch (e: any) {
      alert(e.message);
    } finally {
      setClearing(false);
    }
  };
  const running = agents.filter((a) => a.status === 'running').length;
  const queued = agents.filter((a) => a.status === 'queued').length;
  const now = useNow(running > 0);

  const projects = projectId ? app.projects.filter((p) => p.id === projectId) : app.projects.filter((p) => tasks.some((t) => t.projectId === p.id));

  return (
    <aside className="mission">
      {resizer}
      <header className="mission-head" data-drag>
        <div className="mission-title">
          <h2>{project ? project.name : errands ? 'Errands' : 'Mission control'}</h2>
          {(project || errands) && (
            <button className="icon-btn ghost" title="Show everything" onClick={() => onProject(null)}>
              <X size={15} />
            </button>
          )}
        </div>
        {project ? (
          <>
            {project.description && <p className="mission-desc">{project.description}</p>}
            <button className="btn small talk-chief" onClick={onChat}>
              <MessageCircle size={13} /> Talk to Chief about this
            </button>
            <p className="mission-path" title={project.path}>
              <Folder size={12} /> {project.path.replace(/^\/Users\/[^/]+/, '~')}
            </p>
          </>
        ) : errands ? (
          <>
            <p className="mission-desc">Agents Chief started for one-off jobs, not tied to a project. They work in a shared scratch folder.</p>
            {finished.length > 0 && (
              <button className="btn ghost small errands-clear" disabled={clearing} onClick={clear}>
                <Trash2 size={12} /> Clear {finished.length} finished
              </button>
            )}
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
        <Spending app={app} view={projectId} />
      </header>

      <div className="mission-scroll">
        <Limits app={app} />
        <Approvals app={app} projectId={projectId} onOpenAgent={onOpenAgent} />
        {project && <ProjectRun project={project} agentsBusy={agents.filter((a) => a.status === 'running').length} />}
        {project && <OpenFlags app={app} project={project} />}
        {!errands && <Upcoming app={app} projectId={projectId} onProject={onProject} />}

        <section>
          <h3>Agents</h3>
          {agents.length === 0 ? (
            <div className="empty">
              <Bot size={20} />
              <p>
                {errands
                  ? 'No errands. Agents Chief starts for one-off jobs, outside any project, show up here.'
                  : 'No agents yet. When Chief delegates work, each agent shows up here with what it’s doing live.'}
              </p>
            </div>
          ) : (
            agents.map((a) => (
              <AgentCard
                key={a.id}
                agent={a}
                now={now}
                active={a.id === activeAgent}
                project={projectId ? undefined : (app.projects.find((p) => p.id === a.projectId)?.name ?? 'Errand')}
                task={app.tasks.find((t) => t.id === a.taskId)}
                onOpen={() => onOpenAgent(a.id)}
                catalog={app.connectorCatalog}
                outcome={app.outcomes?.find((o) => o.agentId === a.id)}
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
                          <TaskIcon status={t.status} needsYou={t.status === 'blocked' && flagOn(t.id)?.waitingOn !== 'external' && !!flagOn(t.id)} />
                        </button>
                        <div className="task-body">
                          <span className="task-title">{t.title}</span>
                          {t.due && t.status !== 'done' && <span className={`task-due due-${dueLabel(t.due).tone}`}>{dueLabel(t.due).text}</span>}
                          {t.notes && <span className="task-notes">{t.notes}</span>}
                          {t.status === 'blocked' && flagOn(t.id) && <Waiting text={flagOn(t.id)!.text} onUser={flagOn(t.id)!.waitingOn !== 'external'} />}
                          {/* Under the task, so a long agent name fits instead of being cut off. */}
                          {owner && (
                            <button className="task-owner" onClick={() => onOpenAgent(owner.id)} title={`Open ${owner.name}`}>
                              <ProviderMark provider={owner.provider} />
                              {owner.name}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
              </div>
            ))}
          </section>
        )}

        {project && <NotebookSection app={app} project={project} />}
        {project && <ProjectFiles project={project} agentsBusy={agents.filter((a) => a.status === 'running').length} />}
      </div>
    </aside>
  );
}

/** Money spent per use in this view: finished turns from the spending record, plus what agents still
 *  working have spent so far. Only the hosted providers (OpenRouter, Stav) charge per use. */
function Spending({ app, view }: { app: AppState; view: string | null }) {
  const s = summarize(app.spending, view);
  // Spending not in the record yet (a turn still running): each agent's total minus what's recorded for it.
  const recorded = new Map<string, number>();
  for (const e of app.spending ?? []) recorded.set(e.agentId, (recorded.get(e.agentId) ?? 0) + e.usd);
  const live = app.agents.filter((a) => a.role === 'worker' && isHostedId(a.provider) && inView(a.projectId, view)).reduce((sum, a) => sum + Math.max(0, a.costUsd - (recorded.get(a.id) ?? 0)), 0);
  const total = s.total + live;
  if (total <= 0) return null;
  const projectName = (id: string | null) => (id ? (app.projects.find((p) => p.id === id)?.name ?? 'Deleted project') : 'Errands and the main chat');
  const lines = [
    'Charged per use, at OpenRouter’s or Stav’s prices. Claude, Codex, local models and free models cost nothing per use.',
    '',
    ...(view === null && s.byProject.length > 1 ? [...s.byProject.map((p) => `${projectName(p.projectId)}: ${fmtUsd(p.usd)}`), ''] : []),
    ...s.byModel.map((m) => `${m.model || 'unknown model'}: ${fmtUsd(m.usd)}`),
    ...(live > 0 ? [`Agents still working: ${fmtUsd(live)} so far`] : []),
  ];
  return (
    <div className="spend-line" title={lines.join('\n')}>
      <Coins size={12} />
      <span>Spent per use</span>
      <b>{fmtUsd(total)}</b>
      {s.month + live < total - 1e-9 && <span className="muted">· {fmtUsd(s.month + live)} this month</span>}
      {s.today + live > 0 && s.today + live < total - 1e-9 && <span className="muted">· {fmtUsd(s.today + live)} today</span>}
    </div>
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
  catalog,
  outcome,
}: {
  catalog?: ConnectorSummary[];
  outcome?: Outcome;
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
          : a.result
              .replace(/[#*`>_]/g, '')
              .replace(/\s+/g, ' ')
              .trim();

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
        <span className="agent-model" title={`${a.activeModel || a.model || 'The provider’s default model'}${a.modelWhy ? ` — ${a.modelWhy}` : ''}`}>
          <Cpu size={11} /> {modelLabel(a)}
        </span>
        {a.quick && (
          <span className="agent-quick" title={`A quick job: one request to the local model, no tools${a.quick.inputs.length ? `. Read: ${a.quick.inputs.join(', ')}` : ''}`}>
            <Zap size={11} /> Quick{a.quick.json ? ' · JSON' : ''}
          </span>
        )}
        {a.fellBackFrom && (
          <span className="agent-moved" title={`Moved from ${NAME[a.fellBackFrom.provider]} when its usage limit ran out`}>
            <ArrowRightLeft size={11} /> from {NAME[a.fellBackFrom.provider]}
          </span>
        )}
        {a.access?.map((x) => (
          <span key={x} className="agent-access" title={accessText(x, catalog).title}>
            {/gmail|email/.test(accessText(x).id) ? <Mail size={11} /> : /calendar/.test(accessText(x).id) ? <CalendarDays size={11} /> : <Sheet size={11} />} {accessText(x, catalog).tag}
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
        {outcome?.verdict && (
          <span
            className={`agent-verdict ${outcome.verdict}`}
            title={`${outcome.verdict === 'good' ? 'Good result' : 'Not a good result'}, rated by ${outcome.by === 'user' ? 'you' : 'Chief'}${outcome.reason ? `: ${outcome.reason}` : ''}`}
          >
            {outcome.verdict === 'good' ? <ThumbsUp size={11} /> : <ThumbsDown size={11} />}
            {outcome.by === 'chief' ? ' Chief' : ''}
          </span>
        )}
        {a.tokensIn + a.tokensOut > 0 && (
          <span>
            <Coins size={11} /> {isHostedId(a.provider) && a.costUsd > 0 ? `$${a.costUsd < 0.01 ? a.costUsd.toFixed(4) : a.costUsd.toFixed(2)}` : fmtTokens(a.tokensIn + a.tokensOut)}
          </span>
        )}
      </div>
      {a.modelWhy && <p className="agent-why">{a.modelWhy}</p>}
    </button>
  );
}

/** A task waiting on you (or on someone else): what's needed, in two lines, with the rest on request. */
function Waiting({ text, onUser }: { text: string; onUser: boolean }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 110;
  return (
    <span className={`task-waiting ${onUser ? 'you' : ''}`}>
      <b>{onUser ? 'Needs you' : 'Waiting on someone else'}</b>
      <span className={open ? '' : 'clamp2'}>{text}</span>
      {long && (
        <button className="notice-link" onClick={() => setOpen(!open)}>
          {open ? 'less' : 'more'}
        </button>
      )}
    </span>
  );
}
