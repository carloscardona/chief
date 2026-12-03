import { useEffect, useState } from 'react';
import { BookOpen, Bot, Briefcase, FolderKanban, LayoutGrid, MessageCircle, Settings as Cog, Target, TrendingUp, Trash2 } from 'lucide-react';
import type { AppState } from '../shared/types';
import { api, connect, useStore } from './store';
import { ERRANDS, Logo, providerName } from './bits';
import { Chat } from './Chat';
import { Setup } from './Setup';
import { Mission } from './Mission';
import { AgentDrawer } from './AgentDrawer';
import { SettingsModal } from './Settings';
import { PlaybooksModal } from './Playbooks';
import { GoalsModal } from './Goals';
import { TrackRecordModal } from './TrackRecordPage';
import { weekOf } from '../shared/goals';
import { fullest, overReserve, usageText, windowsFor } from '../shared/usage';
import { HOSTED_IDS, isHostedId } from '../shared/hosted';
import { Resizer, usePanels, useWindowDrag } from './layout';
import { Locked } from './Locked';

/** When each project's conversation was last looked at, on this device. */
const SEEN = 'chief.threadSeen';
function seenMap(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(SEEN) || '{}');
  } catch {
    return {};
  }
}
const seenAt = (id: string) => seenMap()[id] ?? 0;
function markSeen(id: string) {
  try {
    localStorage.setItem(SEEN, JSON.stringify({ ...seenMap(), [id]: Date.now() }));
  } catch {
    /* private window */
  }
}

export function App() {
  const app = useStore((s) => s.app);
  const connected = useStore((s) => s.connected);
  const locked = useStore((s) => s.locked);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const [playbooks, setPlaybooks] = useState(false);
  const [goals, setGoals] = useState(false);
  const [record, setRecord] = useState(false);
  /** Phone layout: which of the three panes is on screen. */
  const [tab, setTab] = useState<'chat' | 'mission' | 'projects'>('chat');
  const layout = usePanels();
  useWindowDrag();

  useEffect(connect, []);
  // Opened from an approval notification: go straight to what's waiting.
  useEffect(() => {
    const go = (url: string) => {
      const q = new URL(url, location.href).searchParams;
      if (q.has('approvals')) {
        setTab('mission');
        setProjectId(null);
        setAgentId(null);
      }
      // Links in Chief's events (n8n, notifications) can open one agent.
      const agent = q.get('agent');
      if (agent && /^[\w-]{1,40}$/.test(agent)) {
        setTab('mission');
        setAgentId(agent);
      }
    };
    go(location.href);
    if (location.search) history.replaceState(null, '', location.pathname);
    const onMsg = (e: MessageEvent) => e.data?.type === 'open' && go(e.data.url);
    navigator.serviceWorker?.addEventListener('message', onMsg);
    return () => navigator.serviceWorker?.removeEventListener('message', onMsg);
  }, []);
  // A project's conversation is on screen: it's been seen (again whenever something new arrives).
  const shownAt = projectId ? app?.pmThreads?.[projectId]?.lastAt : undefined;
  useEffect(() => {
    if (projectId && projectId !== ERRANDS) markSeen(projectId);
  }, [projectId, shownAt]);
  useEffect(() => {
    if (app && projectId && projectId !== ERRANDS && !app.projects.some((p) => p.id === projectId)) setProjectId(null);
    if (app && agentId && !app.agents.some((a) => a.id === agentId)) setAgentId(null);
  }, [app, projectId, agentId]);

  if (locked) return <Locked pair={locked.pair} />;
  if (!app) return <div className="boot">Connecting to Chief…</div>;

  // A new install starts with the setup screen (Settings › Run setup again brings it back).
  if (!app.settings.setupDoneAt && !app.mock) return <Setup app={app} />;

  const running = app.agents.filter((a) => a.role === 'worker' && a.status === 'running').length;
  const waiting = app.approvals.filter((a) => a.status === 'pending').length;
  const pickProject = (id: string | null) => {
    setProjectId(id);
    setTab('mission');
  };

  return (
    <div className={`shell tab-${tab} ${layout.className}`} style={layout.style}>
      <Sidebar
        app={app}
        projectId={projectId}
        onProject={pickProject}
        onSettings={() => setSettings(true)}
        onPlaybooks={() => setPlaybooks(true)}
        onGoals={() => setGoals(true)}
        onRecord={() => setRecord(true)}
        resizer={<Resizer side="left" width={layout.panels.left.w} onWidth={(w) => layout.setWidth('left', w)} />}
      />
      <Chat
        app={app}
        projectId={projectId}
        onProject={setProjectId}
        onOpenAgent={setAgentId}
        onSettings={() => setSettings(true)}
        onPlaybooks={() => setPlaybooks(true)}
        panels={layout.panels}
        onTogglePanel={layout.toggle}
      />
      <Mission
        app={app}
        projectId={projectId}
        onProject={setProjectId}
        onOpenAgent={setAgentId}
        activeAgent={agentId}
        onChat={() => setTab('chat')}
        resizer={<Resizer side="right" width={layout.panels.right.w} onWidth={(w) => layout.setWidth('right', w)} />}
      />
      {agentId && <AgentDrawer app={app} agentId={agentId} onClose={() => setAgentId(null)} />}
      {settings && <SettingsModal app={app} onClose={() => setSettings(false)} />}
      {playbooks && <PlaybooksModal app={app} onClose={() => setPlaybooks(false)} />}
      {goals && <GoalsModal app={app} onClose={() => setGoals(false)} />}
      {record && <TrackRecordModal app={app} onClose={() => setRecord(false)} />}
      <nav className="tabbar">
        <button className={tab === 'chat' ? 'on' : ''} onClick={() => setTab('chat')}>
          <MessageCircle size={20} />
          <span>Chief</span>
        </button>
        <button className={tab === 'mission' ? 'on' : ''} onClick={() => setTab('mission')}>
          <Bot size={20} />
          <span>Agents</span>
          {waiting > 0 ? <i className="tab-badge alert">{waiting}</i> : running > 0 && <i className="tab-badge">{running}</i>}
        </button>
        <button className={tab === 'projects' ? 'on' : ''} onClick={() => setTab('projects')}>
          <FolderKanban size={20} />
          <span>Projects</span>
        </button>
        <button className={settings ? 'on' : ''} onClick={() => setSettings(true)}>
          <Cog size={20} />
          <span>Settings</span>
        </button>
      </nav>
      {!connected && <div className="offline">Reconnecting…</div>}
    </div>
  );
}

function Sidebar({
  app,
  projectId,
  onProject,
  onSettings,
  onPlaybooks,
  onGoals,
  onRecord,
  resizer,
}: {
  app: AppState;
  projectId: string | null;
  onProject: (id: string | null) => void;
  onSettings: () => void;
  onPlaybooks: () => void;
  onGoals: () => void;
  onRecord: () => void;
  resizer: React.ReactNode;
}) {
  const workers = app.agents.filter((a) => a.role === 'worker');
  const running = workers.filter((a) => a.status === 'running').length;
  const errands = workers.filter((a) => !a.projectId);
  const errandsLive = errands.filter((a) => a.status === 'running').length;
  const thisWeek = weekOf(Date.now());
  const activeGoals = (app.goals ?? []).filter((g) => g.status === 'active').length;
  const plansWaiting = (app.goals ?? []).filter((g) => g.plan?.status === 'draft' && g.plan.week === thisWeek).length;

  return (
    <aside className="sidebar">
      {resizer}
      {/* In the Mac app the window buttons sit above this; the whole strip moves the window. */}
      <div className="brand" data-drag>
        <Logo />
        <div>
          <b>Chief</b>
          {app.mock && <span>Demo mode</span>}
        </div>
      </div>

      <nav>
        <button className={`nav-item ${projectId === null ? 'on' : ''}`} onClick={() => onProject(null)}>
          <LayoutGrid size={15} />
          <span className="grow">Everything</span>
          {running > 0 && <span className="live-count">{running}</span>}
        </button>

        {(errands.length > 0 || projectId === ERRANDS) && (
          <button className={`nav-item ${projectId === ERRANDS ? 'on' : ''}`} onClick={() => onProject(ERRANDS)} title="Agents Chief started for one-off jobs, not tied to a project">
            <Briefcase size={15} />
            <span className="grow">Errands</span>
            {errandsLive > 0 ? <span className="live-count">{errandsLive}</span> : <span className="muted">{errands.length}</span>}
          </button>
        )}

        <div className="nav-label">Projects</div>
        {app.projects.length === 0 && <p className="nav-empty">Tell Chief what you’re working on and projects will appear here.</p>}
        {app.projects.map((p) => {
          const tasks = app.tasks.filter((t) => t.projectId === p.id);
          const done = tasks.filter((t) => t.status === 'done').length;
          const live = workers.filter((a) => a.projectId === p.id && a.status === 'running').length;
          const unread = projectId !== p.id && (app.pmThreads?.[p.id]?.lastAt ?? 0) > seenAt(p.id);
          return (
            <div key={p.id} className={`nav-item project ${projectId === p.id ? 'on' : ''}`}>
              <button className="project-main" onClick={() => onProject(p.id)}>
                <i className={`dot dot-${live ? 'running' : p.status}`} />
                <span className="grow name">{p.name}</span>
                {unread && <i className="unread" title="New in this project’s conversation" />}
                {live > 0 ? (
                  <span className="live-count">{live}</span>
                ) : (
                  tasks.length > 0 && (
                    <span className="count">
                      {done}/{tasks.length}
                    </span>
                  )
                )}
              </button>
              <button
                className="icon-btn ghost project-del"
                title="Remove project from Chief (files on disk are kept)"
                onClick={() => {
                  if (confirm(`Remove “${p.name}” from Chief? Its agents and tasks are removed; the workspace folder stays on disk.`)) api('DELETE', `/projects/${p.id}`);
                }}
              >
                <Trash2 size={13} />
              </button>
            </div>
          );
        })}
      </nav>

      <div className="sidebar-foot">
        {(['claude', 'codex', 'local', ...HOSTED_IDS] as const)
          .filter((k) => !!app.health[k] && (!isHostedId(k) || !!app[k]))
          .map((k) => {
            const h = app.health[k];
            const ok = h.installed && h.loggedIn;
            const lim = app.limits?.[k];
            const limited = ok && !!lim && lim.until > Date.now();
            const paused = !!app.settings.paused?.[k];
            const used = windowsFor(app, k);
            const pct = fullest(used);
            const near = !!overReserve(used, app.settings.usageReserve ?? 0);
            return (
              <button
                key={k}
                className="health"
                onClick={onSettings}
                title={limited ? lim.message : [h.detail.replace(/`/g, ''), usageText(used) && `Used: ${usageText(used)}`].filter(Boolean).join('\n')}
              >
                <i className={`dot ${paused ? 'dot-off' : limited ? 'dot-warn' : ok ? 'dot-ok' : 'dot-off'}`} />
                <span className="grow">{k === 'local' ? 'Local models' : providerName[k]}</span>
                <span className={(limited || near) && !paused ? 'limit-tag' : 'muted'}>
                  {paused
                    ? 'Paused'
                    : limited
                      ? 'Limit reached'
                      : ok && pct >= 0
                        ? `${Math.round(pct)}% used`
                        : ok
                          ? 'Ready'
                          : h.outdated
                            ? 'Update'
                            : h.detail === 'checking…'
                              ? '…'
                              : k === 'local'
                                ? h.installed
                                  ? 'No models'
                                  : 'Off'
                                : h.installed
                                  ? 'Sign in'
                                  : 'Not installed'}
                </span>
              </button>
            );
          })}
        <button className="nav-item" onClick={onGoals}>
          <Target size={15} />
          <span className="grow">Goals</span>
          {plansWaiting > 0 ? (
            <span className="live-count" title="Plans waiting for your OK">
              {plansWaiting}
            </span>
          ) : (
            activeGoals > 0 && <span className="muted">{activeGoals}</span>
          )}
        </button>
        <button className="nav-item" onClick={onRecord} title="Is Chief getting better? This month's report card and how each model did">
          <TrendingUp size={15} />
          <span className="grow">Track record</span>
        </button>
        <button className="nav-item" onClick={onPlaybooks}>
          <BookOpen size={15} />
          <span className="grow">Playbooks</span>
          {app.playbooks.length > 0 && <span className="muted">{app.playbooks.length}</span>}
        </button>
        <button className="nav-item" onClick={onSettings}>
          <Cog size={15} />
          <span className="grow">Settings</span>
        </button>
      </div>
    </aside>
  );
}
