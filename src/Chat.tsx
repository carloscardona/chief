import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowUp, PanelLeft, PanelRight, Bell, BookOpen, ChevronRight, Command as CommandIcon, FileText, Paperclip, RotateCcw, Square, TriangleAlert, X } from 'lucide-react';
import type { AgentEvent, AppState, Attachment } from '../shared/types';
import { describeTool, modelLabel } from '../shared/describe';
import { api, loadEvents, upload, useStore } from './store';
import { ERRANDS, Logo, MD, providerName, toolIcon } from './bits';
import type { Panels } from './layout';

const EMPTY: AgentEvent[] = [];

type Block =
  | { type: 'user'; ev: AgentEvent }
  | { type: 'text'; ev: AgentEvent }
  | { type: 'error'; ev: AgentEvent }
  | { type: 'notice'; ev: AgentEvent }
  | { type: 'reminder'; ev: AgentEvent }
  | { type: 'actions'; key: string; tools: AgentEvent[] };

function toBlocks(events: AgentEvent[]): Block[] {
  const blocks: Block[] = [];
  for (const ev of events) {
    if (ev.parentToolId) continue;
    if (ev.kind === 'tool') {
      const last = blocks[blocks.length - 1];
      if (last?.type === 'actions') last.tools.push(ev);
      else blocks.push({ type: 'actions', key: ev.id, tools: [ev] });
    } else if (ev.kind === 'user' || ev.kind === 'text' || ev.kind === 'error' || ev.kind === 'notice' || ev.kind === 'reminder') {
      blocks.push({ type: ev.kind, ev });
    }
  }
  return blocks;
}

export const SUGGESTIONS = [
  'Plan a 5-day trip to Lisbon in May for two, mid-range budget',
  'Build a landing page for my side project and get it ready to deploy',
  'Research the best standing desks under $600 and recommend one',
];

/** Where a conversation's events live: "pm" for the main chat, "pm.<projectId>" for a project's. */
export const chatKey = (thread: string) => (thread === 'main' ? 'pm' : `pm.${thread}`);
/** The conversation shown for the selected project: its own, or the main chat. */
export const threadFor = (app: AppState, projectId: string | null) => (projectId && projectId !== ERRANDS && app.projects.some((p) => p.id === projectId) ? projectId : 'main');

export function Chat({
  app,
  projectId,
  onProject,
  onOpenAgent,
  onSettings,
  onPlaybooks,
  panels,
  onTogglePanel,
}: {
  app: AppState;
  projectId: string | null;
  onProject: (id: string | null) => void;
  onOpenAgent: (id: string) => void;
  onSettings: () => void;
  onPlaybooks: () => void;
  panels?: Panels;
  onTogglePanel?: (side: 'left' | 'right') => void;
}) {
  const thread = threadFor(app, projectId);
  const key = chatKey(thread);
  const project = app.projects.find((p) => p.id === thread);
  useEffect(() => void loadEvents(key), [key]);
  const events = useStore((s) => s.events[key]) ?? EMPTY;
  const streaming = useStore((s) => s.streaming[key]) ?? '';
  const pm = app.agents.find((a) => a.id === 'pm')!;
  const here = (app.pmActiveThread || 'main') === thread;
  const busy = pm.status === 'running' && here;
  /** Chief is answering in another conversation: what's sent here waits for it. */
  const elsewhere = pm.status === 'running' && !here;
  const elsewhereName = elsewhere ? (app.projects.find((p) => p.id === app.pmActiveThread)?.name ?? 'the main chat') : '';
  const blocks = useMemo(() => toBlocks(events), [events]);
  const lastImported = useMemo(() => {
    let n = -1;
    blocks.forEach((b, i) => 'ev' in b && b.ev.imported && (n = i));
    return n;
  }, [blocks]);
  const reset = () =>
    confirm(project ? `Start the conversation about ${project.name} over? The project, its tasks and agents are kept.` : 'Start a new conversation with Chief? Projects, tasks and memory are kept.') &&
    api('POST', '/pm/reset', { thread });

  // spawn_agent tool call -> the agent it created, so the chip can open it.
  const spawned = useMemo(() => {
    const map: Record<string, string> = {};
    for (const e of events)
      if (e.kind === 'tool_result' && e.toolId && e.text?.includes('agent_id')) {
        try {
          map[e.toolId] = JSON.parse(e.text).agent_id;
        } catch {
          /* not a spawn result */
        }
      }
    return map;
  }, [events]);

  const block = (b: Block) => {
    switch (b.type) {
      case 'user':
        return (
          <div key={b.ev.id} className={`msg-user ${b.ev.from ? 'from-bot' : ''}${b.ev.imported ? ' imported' : ''}`}>
            {b.ev.from && <span className="msg-from">From {b.ev.from}</span>}
            <div>
              {b.ev.playbook && (
                <span className="msg-playbook" title="Asked Chief to follow this playbook">
                  <BookOpen size={12} /> {app.playbooks.find((p) => p.slug === b.ev.playbook)?.name ?? b.ev.playbook}
                </span>
              )}
              {b.ev.text}
              {b.ev.files?.length ? <FileChips files={b.ev.files} thread={b.ev.imported ? 'main' : thread} /> : null}
            </div>
          </div>
        );
      case 'text':
        return (
          <div key={b.ev.id} className={`msg-pm${b.ev.imported ? ' imported' : ''}`}>
            <MD text={b.ev.text ?? ''} />
          </div>
        );
      case 'error':
        return (
          <div key={b.ev.id} className="msg-error">
            <TriangleAlert size={15} />
            <span>{b.ev.text}</span>
          </div>
        );
      case 'notice':
        // A notice about a project's conversation opens it.
        return b.ev.thread && app.projects.some((p) => p.id === b.ev.thread) ? (
          <div key={b.ev.id} className="msg-notice">
            <button className="notice-link" onClick={() => onProject(b.ev.thread!)}>
              {b.ev.text} <ChevronRight size={12} />
            </button>
          </div>
        ) : (
          <div key={b.ev.id} className="msg-notice">
            <span>{b.ev.text}</span>
          </div>
        );
      case 'reminder':
        return (
          <div key={b.ev.id} className="msg-reminder">
            <Bell size={15} />
            <div>
              <label>
                Reminder · {new Date(b.ev.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                {b.ev.thread && b.ev.thread !== thread && app.projects.some((p) => p.id === b.ev.thread) && (
                  <>
                    {' · '}
                    <button className="notice-link" onClick={() => onProject(b.ev.thread!)}>
                      {app.projects.find((p) => p.id === b.ev.thread)!.name}
                    </button>
                  </>
                )}
              </label>
              <MD text={b.ev.text ?? ''} />
            </div>
          </div>
        );
      case 'actions':
        return (
          <div key={b.key} className="actions">
            {b.tools.map((t) => {
              const d = describeTool(t.toolName!, t.input);
              const Icon = toolIcon(t.toolName!);
              const target = spawned[t.toolId!] ?? (t.input as any)?.agent_id;
              const exists = target && app.agents.some((a) => a.id === target);
              return (
                <button key={t.id} className="action" disabled={!exists} onClick={() => exists && onOpenAgent(target)}>
                  <Icon size={14} />
                  <b>{d.label}</b>
                  <span>{d.detail}</span>
                  {exists && <ChevronRight size={14} className="go" />}
                </button>
              );
            })}
          </div>
        );
    }
  };

  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [blocks, streaming, busy]);

  const provider = app.settings.pmProvider === 'mock' ? null : app.health[app.settings.pmProvider];
  const unavailable = provider && provider.detail !== 'checking…' && !(provider.installed && provider.loggedIn);
  const working = app.agents.filter((a) => a.role === 'worker' && a.status === 'running').length;

  return (
    <main className="chat">
      <header className="chat-head" data-drag>
        {onTogglePanel && (
          <button
            className={`icon-btn ghost panel-toggle ${panels?.left.open ? 'on' : ''}`}
            title={`${panels?.left.open ? 'Hide' : 'Show'} the sidebar (⌘⌥S)`}
            aria-label={`${panels?.left.open ? 'Hide' : 'Show'} the sidebar`}
            onClick={() => onTogglePanel('left')}
          >
            <PanelLeft size={16} />
          </button>
        )}
        <div className="chat-title">
          {project && (
            <button className="chat-back" onClick={() => onProject(null)} title="Back to the main chat">
              <ArrowLeft size={13} /> Main chat
            </button>
          )}
          <h1>Chief{project && <span className="chat-project"> · {project.name}</span>}</h1>
          <p>
            {busy ? 'Thinking…' : elsewhere ? `Answering in ${elsewhereName}…` : working ? `${working} agent${working > 1 ? 's' : ''} working` : 'Ready when you are'}
            {pm.activeModel && <span className="chat-model"> · {modelLabel(pm)}</span>}
          </p>
        </div>
        {events.length > 0 && (
          <button
            className="btn ghost"
            title={project ? 'Start this project’s conversation over. The project is kept.' : 'Start a fresh conversation. Projects, tasks and memory are kept.'}
            onClick={reset}
          >
            <RotateCcw size={14} /> {project ? 'Start over' : 'New conversation'}
          </button>
        )}
        {onTogglePanel && (
          <button
            className={`icon-btn ghost panel-toggle ${panels?.right.open ? 'on' : ''}`}
            title={`${panels?.right.open ? 'Hide' : 'Show'} Mission control (⌘⌥M)`}
            aria-label={`${panels?.right.open ? 'Hide' : 'Show'} Mission control`}
            onClick={() => onTogglePanel('right')}
          >
            <PanelRight size={16} />
          </button>
        )}
      </header>

      <div
        className="chat-scroll"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        <div className="chat-col">
          {unavailable && (
            <button className="banner" onClick={onSettings}>
              <TriangleAlert size={16} />
              <span>
                <b>{providerName[app.settings.pmProvider]} isn’t ready.</b> {provider!.detail.replace(/`/g, '')}. Chief can’t respond until it is.
              </span>
              <ChevronRight size={16} />
            </button>
          )}

          {blocks.length === 0 && !busy && project ? (
            <div className="hello">
              <Logo size={44} />
              <h2>{project.name}</h2>
              <p>Your conversation with Chief about this project. Ask where things stand, change the plan, or start the next step.</p>
              <div className="suggestions">
                {['What’s the latest?', 'What’s left to do?'].map((s) => (
                  <button key={s} onClick={() => api('POST', '/chat', { text: s, thread })}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : blocks.length === 0 && !busy ? (
            <div className="hello">
              <Logo size={44} />
              <h2>What are we working on?</h2>
              <p>Tell me about anything on your plate. I’ll break it down, put agents on it, and keep you posted — you only ever talk to me.</p>
              <div className="suggestions">
                {SUGGESTIONS.map((s) => (
                  <button key={s} onClick={() => api('POST', '/chat', { text: s })}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            blocks.map((b, i) => {
              const el = block(b);
              const first = i === 0 && lastImported >= 0;
              const last = i === lastImported && lastImported < blocks.length - 1;
              if (!first && !last) return el;
              return (
                <Fragment key={`imp-${'ev' in b ? b.ev.id : b.key}`}>
                  {first && <div className="chat-divider">From the main chat</div>}
                  {el}
                  {last && <div className="chat-divider">Now</div>}
                </Fragment>
              );
            })
          )}

          {streaming && (
            <div className="msg-pm streaming">
              <MD text={streaming} />
            </div>
          )}
          {busy && !streaming && (
            <div className="typing">
              <i />
              <i />
              <i />
            </div>
          )}
        </div>
      </div>

      <Composer app={app} busy={busy} elsewhere={elsewhere} thread={thread} projectName={project?.name} onPlaybooks={onPlaybooks} />
    </main>
  );
}

/** What "/" offers: your playbooks, then a few built-in commands. */
type Command = { name: string; title: string; hint: string; kind: 'playbook' | 'playbooks' | 'save' | 'new' | 'checkin' };
const BUILTINS: Command[] = [
  { name: 'playbooks', title: 'Playbooks', hint: 'Open your playbooks', kind: 'playbooks' },
  { name: 'save', title: 'Save as playbook', hint: 'Ask Chief to save the job you just did as a playbook', kind: 'save' },
  { name: 'checkin', title: 'Check in now', hint: 'Chief looks over everything and tells you what needs you', kind: 'checkin' },
  { name: 'new', title: 'New conversation', hint: 'Start over with Chief (projects, tasks and memory are kept)', kind: 'new' },
];
/** "/name rest": a command at the very start of the message. Paths like /Users/… don't match. */
const COMMAND = /^\/([a-z0-9][a-z0-9-]*)(?:\s+([\s\S]*))?$/;

function Composer({ app, busy, elsewhere, thread, projectName, onPlaybooks }: { app: AppState; busy: boolean; elsewhere: boolean; thread: string; projectName?: string; onPlaybooks: () => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [pick, setPick] = useState(0);
  const [note, setNote] = useState('');
  const [closed, setClosed] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const pickRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<Pending[]>([]);
  const [dragging, setDragging] = useState(false);
  const ready = files.filter((f) => f.done).map((f) => f.done!);
  const uploading = files.some((f) => !f.done && !f.error);

  // Attached files belong to this conversation's folder: switching conversation drops them.
  useEffect(() => setFiles([]), [thread]);

  const attach = (list: File[]) => {
    setError('');
    const limitMb = app.settings.uploadLimitMb || 50;
    for (const file of list) {
      const id = Math.random().toString(36).slice(2);
      if (file.size > limitMb * 1024 * 1024) {
        setFiles((fs) => [...fs, { id, name: file.name, size: file.size, progress: 0, error: `Over the ${limitMb} MB limit (Settings › Safety)` }]);
        continue;
      }
      const set = (p: Partial<Pending>) => setFiles((fs) => fs.map((f) => (f.id === id ? { ...f, ...p } : f)));
      setFiles((fs) => [...fs, { id, name: file.name, size: file.size, progress: 0, preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined }]);
      upload(file, thread, (progress) => set({ progress }))
        .then((done) => set({ done, name: done.name, progress: 1 }))
        .catch((e) => set({ error: String(e?.message ?? e) }));
    }
  };

  // Files dropped anywhere on the chat column.
  useEffect(() => {
    const zone = wrapRef.current?.closest('main');
    if (!zone) return;
    const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files');
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setDragging(true);
    };
    const over = (e: DragEvent) => hasFiles(e) && e.preventDefault();
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      if (--depth <= 0) {
        depth = 0;
        setDragging(false);
      }
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      attach([...(e.dataTransfer?.files ?? [])]);
    };
    zone.addEventListener('dragenter', enter);
    zone.addEventListener('dragover', over);
    zone.addEventListener('dragleave', leave);
    zone.addEventListener('drop', drop);
    return () => {
      zone.removeEventListener('dragenter', enter);
      zone.removeEventListener('dragover', over);
      zone.removeEventListener('dragleave', leave);
      zone.removeEventListener('drop', drop);
    };
  }, [thread]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 220) + 'px';
  }, [text]);

  const commands: Command[] = useMemo(
    () => [...app.playbooks.map((p) => ({ name: p.slug, title: p.name, hint: p.useWhen || p.description, kind: 'playbook' as const })), ...BUILTINS],
    [app.playbooks],
  );
  // The menu shows while the first word is still being typed.
  const typing = /^\/[a-z0-9-]*$/i.exec(text);
  const query = typing ? text.slice(1).toLowerCase() : '';
  const matches = typing && !closed ? commands.filter((c) => c.name.includes(query) || c.title.toLowerCase().includes(query)) : [];
  useEffect(() => setPick(0), [query]);
  useEffect(() => {
    if (!text.startsWith('/')) setClosed(false);
  }, [text]);

  const choose = (c: Command) => {
    setError('');
    if (c.kind === 'playbook') {
      setText(`/${c.name} `);
      ref.current?.focus();
      return;
    }
    setText('');
    if (c.kind === 'playbooks') onPlaybooks();
    else if (c.kind === 'new')
      confirm(
        projectName ? `Start the conversation about ${projectName} over? The project, its tasks and agents are kept.` : 'Start a new conversation with Chief? Projects, tasks and memory are kept.',
      ) && api('POST', '/pm/reset', { thread });
    else if (c.kind === 'checkin') void api('POST', '/checkin', {}).then((r: any) => setNote(r.woke ? 'Check-in: Chief is looking into what it found.' : `Check-in: ${r.summary}`));
    else if (c.kind === 'save') void post('Save the job we just did as a playbook, so you can do it the same way next time.');
  };

  const post = async (t: string, playbook?: string) => {
    const sent = files;
    setText('');
    setError('');
    setFiles([]);
    try {
      await api('POST', '/chat', { text: t, playbook, thread, files: sent.filter((f) => f.done).map((f) => f.done!.name) });
    } catch (e: any) {
      setError(e.message);
      setText(playbook ? `/${playbook} ${t}` : t);
      setFiles(sent);
    }
  };

  const send = async () => {
    const t = text.trim();
    if (uploading) return setError('Wait for the files to finish uploading.');
    if (!t) {
      if (ready.length) return post('');
      return;
    }
    const m = COMMAND.exec(t);
    if (m) {
      const c = commands.find((x) => x.name === m[1]);
      if (!c) {
        setError(`There's no playbook or command called /${m[1]}. Type / to see them.`);
        return;
      }
      if (c.kind !== 'playbook') return choose(c);
      if (!m[2]?.trim()) {
        setError(`Say what /${c.name} is for, e.g. /${c.name} air fryers under $100.`);
        return;
      }
      return post(m[2].trim(), c.name);
    }
    return post(t);
  };

  return (
    <div className="composer-wrap">
      {matches.length > 0 && (
        <div className="slash-menu" role="listbox">
          {matches.map((c, i) => (
            <button
              key={c.name}
              role="option"
              aria-selected={i === pick}
              className={`slash-item ${i === pick ? 'on' : ''}`}
              onMouseEnter={() => setPick(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(c)}
            >
              {c.kind === 'playbook' ? <BookOpen size={14} /> : <CommandIcon size={14} />}
              <b>/{c.name}</b>
              <span>{c.kind === 'playbook' ? c.hint || c.title : c.hint}</span>
            </button>
          ))}
        </div>
      )}
      {dragging && <div className="drop-overlay">Drop files for Chief</div>}
      {files.length > 0 && (
        <div className="attach-list">
          {files.map((f) => (
            <span key={f.id} className={`attach-chip ${f.error ? 'err' : ''}`} title={f.error ?? f.name}>
              {f.preview ? <img src={f.preview} alt="" /> : <FileText size={14} />}
              <span className="attach-name">{f.name}</span>
              <span className="attach-meta">{f.error ? f.error : f.done ? fmtSize(f.size) : `${Math.round(f.progress * 100)}%`}</span>
              {!f.done && !f.error && <i className="attach-bar" style={{ width: `${f.progress * 100}%` }} />}
              <button
                className="attach-x"
                title="Remove"
                onClick={() => {
                  if (f.preview) URL.revokeObjectURL(f.preview);
                  setFiles((fs) => fs.filter((x) => x.id !== f.id));
                }}
              >
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="composer" ref={wrapRef}>
        <button className="attach-btn" title="Attach files" onClick={() => pickRef.current?.click()}>
          <Paperclip size={17} />
        </button>
        <input
          ref={pickRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            attach([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        <textarea
          ref={ref}
          rows={1}
          autoFocus
          value={text}
          placeholder={projectName ? `Ask Chief about ${projectName}…` : 'Tell Chief about a project, ask for a status, or type / for playbooks…'}
          onChange={(e) => {
            setText(e.target.value);
            setError('');
            setNote('');
          }}
          onPaste={(e) => {
            const pasted = [...e.clipboardData.files];
            if (!pasted.length) return;
            // Copied text that comes with a file (some apps add both) still pastes as text.
            if (!e.clipboardData.getData('text/plain')) e.preventDefault();
            const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
            attach(
              pasted.map((f, i) =>
                /^image\.\w+$/i.test(f.name) || !f.name
                  ? new File([f], `screenshot-${stamp}${pasted.length > 1 ? `-${i + 1}` : ''}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type })
                  : f,
              ),
            );
          }}
          onKeyDown={(e) => {
            if (matches.length) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
                return;
              }
              if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing)) {
                e.preventDefault();
                choose(matches[pick]);
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                setClosed(true);
                return;
              }
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        {busy && !text.trim() && !files.length ? (
          <button className="send stop" title="Stop Chief’s current turn" onClick={() => api('POST', '/pm/stop')}>
            <Square size={13} fill="currentColor" />
          </button>
        ) : (
          <button className="send" disabled={(!text.trim() && !ready.length) || uploading} title={uploading ? 'Uploading…' : 'Send'} onClick={send}>
            <ArrowUp size={17} />
          </button>
        )}
      </div>
      {error ? (
        <p className="composer-note err">{error}</p>
      ) : note ? (
        <p className="composer-note" onClick={() => setNote('')}>
          {note}
        </p>
      ) : (
        <p className="composer-note">
          Enter to send · Shift+Enter for a new line · / for playbooks
          {busy ? ' · messages sent now are read when Chief finishes this turn' : elsewhere ? ' · Chief is answering in another conversation and reads this right after' : ''}
        </p>
      )}
    </div>
  );
}

type Pending = { id: string; name: string; size: number; progress: number; preview?: string; done?: Attachment; error?: string };

const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Files attached to a message: open in a new tab (pages and SVGs download instead). */
function FileChips({ files, thread }: { files: Attachment[]; thread: string }) {
  return (
    <span className="msg-files">
      {files.map((f) => (
        <FileChip key={f.name} f={f} url={`/api/uploads/${encodeURIComponent(f.thread ?? thread)}/${encodeURIComponent(f.name)}`} />
      ))}
    </span>
  );
}

/** One attached file; greyed out as "Removed" once old uploads were cleaned up. */
function FileChip({ f, url }: { f: Attachment; url: string }) {
  const [gone, setGone] = useState(false);
  const image = /^image\/(png|jpe?g|gif|webp)$/.test(f.type);
  useEffect(() => {
    if (image) return;
    let live = true;
    fetch(url, { method: 'HEAD' })
      .then((r) => live && r.status === 404 && setGone(true))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [url, image]);
  if (gone)
    return (
      <span className="msg-file gone" title={`${f.path} was removed (old uploads are cleaned up in Settings › Safety › Files)`}>
        <FileText size={14} />
        <span className="attach-name">{f.name}</span>
        <span className="attach-meta">Removed</span>
      </span>
    );
  return (
    <a className={`msg-file ${image ? 'image' : ''}`} href={url} target="_blank" rel="noreferrer" title={f.path}>
      {image ? <img src={url} alt={f.name} loading="lazy" onError={() => setGone(true)} /> : <FileText size={14} />}
      <span className="attach-name">{f.name}</span>
      <span className="attach-meta">{fmtSize(f.size)}</span>
    </a>
  );
}
