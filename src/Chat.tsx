import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Bell, BookOpen, ChevronRight, Command as CommandIcon, RotateCcw, Square, TriangleAlert } from 'lucide-react';
import type { AgentEvent, AppState } from '../shared/types';
import { describeTool, modelLabel } from '../shared/describe';
import { api, useStore } from './store';
import { Logo, MD, providerName, toolIcon } from './bits';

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

const SUGGESTIONS = [
  'Plan a 5-day trip to Lisbon in May for two, mid-range budget',
  'Build a landing page for my side project and get it ready to deploy',
  'Research the best standing desks under $600 and recommend one',
];

export function Chat({ app, onOpenAgent, onSettings, onPlaybooks }: { app: AppState; onOpenAgent: (id: string) => void; onSettings: () => void; onPlaybooks: () => void }) {
  const events = useStore((s) => s.events.pm) ?? EMPTY;
  const streaming = useStore((s) => s.streaming.pm) ?? '';
  const pm = app.agents.find((a) => a.id === 'pm')!;
  const busy = pm.status === 'running';
  const blocks = useMemo(() => toBlocks(events), [events]);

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
      <header className="chat-head">
        <div>
          <h1>Chief</h1>
          <p>
            {busy ? 'Thinking…' : working ? `${working} agent${working > 1 ? 's' : ''} working` : 'Ready when you are'}
            {pm.activeModel && <span className="chat-model"> · {modelLabel(pm)}</span>}
          </p>
        </div>
        {events.length > 0 && (
          <button
            className="btn ghost"
            title="Start a fresh conversation. Projects, tasks and memory are kept."
            onClick={() => confirm('Start a new conversation with Chief? Projects, tasks and memory are kept.') && api('POST', '/pm/reset')}
          >
            <RotateCcw size={14} /> New conversation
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

          {blocks.length === 0 && !busy ? (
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
            blocks.map((b) => {
              switch (b.type) {
                case 'user':
                  return (
                    <div key={b.ev.id} className={`msg-user ${b.ev.from ? 'from-bot' : ''}`}>
                      {b.ev.from && <span className="msg-from">From {b.ev.from}</span>}
                      <div>
                        {b.ev.playbook && (
                          <span className="msg-playbook" title="Asked Chief to follow this playbook">
                            <BookOpen size={12} /> {app.playbooks.find((p) => p.slug === b.ev.playbook)?.name ?? b.ev.playbook}
                          </span>
                        )}
                        {b.ev.text}
                      </div>
                    </div>
                  );
                case 'text':
                  return (
                    <div key={b.ev.id} className="msg-pm">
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
                  return (
                    <div key={b.ev.id} className="msg-notice">
                      <span>{b.ev.text}</span>
                    </div>
                  );
                case 'reminder':
                  return (
                    <div key={b.ev.id} className="msg-reminder">
                      <Bell size={15} />
                      <div>
                        <label>Reminder · {new Date(b.ev.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</label>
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

      <Composer app={app} busy={busy} onPlaybooks={onPlaybooks} />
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

function Composer({ app, busy, onPlaybooks }: { app: AppState; busy: boolean; onPlaybooks: () => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [pick, setPick] = useState(0);
  const [note, setNote] = useState('');
  const [closed, setClosed] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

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
    else if (c.kind === 'new') confirm('Start a new conversation with Chief? Projects, tasks and memory are kept.') && api('POST', '/pm/reset');
    else if (c.kind === 'checkin')
      void api('POST', '/checkin', {}).then((r: any) => setNote(r.woke ? 'Check-in: Chief is looking into what it found.' : `Check-in: ${r.summary}`));
    else if (c.kind === 'save') void post('Save the job we just did as a playbook, so you can do it the same way next time.');
  };

  const post = async (t: string, playbook?: string) => {
    setText('');
    setError('');
    try {
      await api('POST', '/chat', { text: t, playbook });
    } catch (e: any) {
      setError(e.message);
      setText(playbook ? `/${playbook} ${t}` : t);
    }
  };

  const send = async () => {
    const t = text.trim();
    if (!t) return;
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
      <div className="composer">
        <textarea
          ref={ref}
          rows={1}
          autoFocus
          value={text}
          placeholder="Tell Chief about a project, ask for a status, or type / for playbooks…"
          onChange={(e) => {
            setText(e.target.value);
            setError('');
            setNote('');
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
        {busy && !text.trim() ? (
          <button className="send stop" title="Stop Chief’s current turn" onClick={() => api('POST', '/pm/stop')}>
            <Square size={13} fill="currentColor" />
          </button>
        ) : (
          <button className="send" disabled={!text.trim()} title="Send" onClick={send}>
            <ArrowUp size={17} />
          </button>
        )}
      </div>
      {error ? (
        <p className="composer-note err">{error}</p>
      ) : note ? (
        <p className="composer-note" onClick={() => setNote('')}>{note}</p>
      ) : (
        <p className="composer-note">Enter to send · Shift+Enter for a new line · / for playbooks{busy ? ' · messages sent now are read when Chief finishes this turn' : ''}</p>
      )}
    </div>
  );
}
