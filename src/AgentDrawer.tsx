import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, ChevronRight, CircleCheck, Circle, CircleDot, Eye, Square, ThumbsDown, ThumbsUp, Trash2, TriangleAlert, X } from 'lucide-react';
import type { AgentEvent, AppState, Outcome } from '../shared/types';
import { accessText, describeTool, fmtDuration, fmtTokens, modelLabel } from '../shared/describe';
import { api, loadEvents, useNow, useStore } from './store';
import { MD, ProviderMark, StatusPill, openPreview, toolIcon } from './bits';
import { previewKind } from '../shared/preview';
import { Edits } from './Edits';
import { Approvals } from './Approvals';
import { RememberJob } from './PastJobs';
import { HOSTED, isHostedId } from '../shared/hosted';

const EMPTY: AgentEvent[] = [];

export function AgentDrawer({ app, agentId, onClose }: { app: AppState; agentId: string; onClose: () => void }) {
  const agent = app.agents.find((a) => a.id === agentId);
  const events = useStore((s) => s.events[agentId]) ?? EMPTY;
  const now = useNow(agent?.status === 'running');
  const [text, setText] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    loadEvents(agentId);
    setNote('');
  }, [agentId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const results = useMemo(() => {
    const map: Record<string, AgentEvent> = {};
    for (const e of events) if (e.kind === 'tool_result' && e.toolId) map[e.toolId] = e;
    return map;
  }, [events]);

  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [events]);

  if (!agent) return null;
  const project = app.projects.find((p) => p.id === agent.projectId);
  const task = app.tasks.find((t) => t.id === agent.taskId);
  const live = agent.status === 'running' || agent.status === 'queued';
  const elapsed = agent.startedAt ? (agent.endedAt ?? now) - agent.startedAt : 0;

  const send = async () => {
    const t = text.trim();
    if (!t) return;
    setText('');
    try {
      const r = await api('POST', `/agents/${agent.id}/message`, { text: t });
      setNote(String(r.result ?? '').startsWith('queued') ? 'Queued — the agent will read this when its current turn ends.' : '');
    } catch (e: any) {
      setNote(e.message);
      setText(t);
    }
  };

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <section className="drawer" role="dialog" aria-label={agent.name}>
        <header className="drawer-head">
          <div className="drawer-title">
            <ProviderMark provider={agent.provider} withName />
            <h2>{agent.name}</h2>
            <StatusPill status={agent.status} />
            <span className="grow" />
            {live ? (
              <button className="btn danger" onClick={() => api('POST', `/agents/${agent.id}/stop`)}>
                <Square size={11} fill="currentColor" /> Stop
              </button>
            ) : (
              <button
                className="icon-btn ghost"
                title="Remove this agent and its transcript"
                onClick={() => confirm(`Remove ${agent.name} and its transcript?`) && api('DELETE', `/agents/${agent.id}`)}
              >
                <Trash2 size={15} />
              </button>
            )}
            <button className="icon-btn ghost" onClick={onClose} title="Close (Esc)">
              <X size={17} />
            </button>
          </div>
          <div className="drawer-sub">
            {project && <span>{project.name}</span>}
            {task && <span>{task.title}</span>}
            {agent.startedAt && <span>{fmtDuration(elapsed)}</span>}
            <span>{agent.toolCalls} tool calls</span>
            {agent.tokensIn + agent.tokensOut > 0 && <span>{fmtTokens(agent.tokensIn + agent.tokensOut)} tokens</span>}
            {isHostedId(agent.provider) && agent.costUsd > 0 && (
              <span title={`Worked out from ${HOSTED[agent.provider].name}’s prices for this model`}>≈ ${agent.costUsd < 0.01 ? agent.costUsd.toFixed(4) : agent.costUsd.toFixed(2)} of credit</span>
            )}
            <span title={agent.activeModel || agent.model || ''}>{modelLabel(agent)}</span>
            {agent.access?.length ? <span>{agent.access.map((x) => accessText(x, app.connectorCatalog).does).join(' · ')}</span> : null}
          </div>
          {agent.modelWhy && (
            <p className="drawer-why">
              <b>Why {modelLabel(agent)}:</b> {agent.modelWhy}
            </p>
          )}
          {agent.role === 'worker' && !agent.quick && agent.status !== 'running' && agent.status !== 'queued' && app.outcomes && (
            <Verdict agentId={agent.id} outcome={app.outcomes.find((o) => o.agentId === agent.id)} />
          )}
          <RememberJob agent={agent} app={app} />
          {agent.todos.length > 0 && (
            <ul className="todos">
              {agent.todos.map((t, i) => (
                <li key={i} className={`todo-${t.status}`}>
                  {t.status === 'completed' ? <CircleCheck size={14} /> : t.status === 'in_progress' ? <CircleDot size={14} /> : <Circle size={14} />}
                  {t.text}
                </li>
              ))}
            </ul>
          )}
          <Approvals app={app} agentId={agent.id} />
          <Edits agent={agent} />
        </header>

        <div
          className="drawer-scroll"
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
        >
          {events.map((e) => (
            <Row key={e.id} ev={e} result={e.toolId ? results[e.toolId] : undefined} running={agent.status === 'running'} />
          ))}
          {agent.status === 'running' && (
            <div className="row-live">
              <span className="shimmer">{agent.activity || 'Working…'}</span>
            </div>
          )}
        </div>

        <div className="composer-wrap">
          <div className="composer">
            <textarea
              rows={1}
              value={text}
              placeholder={`Message ${agent.name} directly…`}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <button className="send" disabled={!text.trim()} onClick={send} title="Send">
              <ArrowUp size={17} />
            </button>
          </div>
          <p className="composer-note">{note || 'Chief is told when this agent finishes, including turns you start here.'}</p>
        </div>
      </section>
    </>
  );
}

function Row({ ev, result, running }: { ev: AgentEvent; result?: AgentEvent; running: boolean }) {
  const [open, setOpen] = useState(false);
  const nested = ev.parentToolId ? ' nested' : '';

  switch (ev.kind) {
    case 'manager':
    case 'user':
      return (
        <div className={`row-brief${nested}`}>
          <label>{ev.kind === 'manager' ? 'From Chief' : 'From you'}</label>
          <div className={open || (ev.text ?? '').length < 420 ? '' : 'clamp'}>{ev.text}</div>
          {(ev.text ?? '').length >= 420 && (
            <button className="link" onClick={() => setOpen(!open)}>
              {open ? 'Show less' : 'Show full brief'}
            </button>
          )}
        </div>
      );
    case 'text':
      return (
        <div className={`row-text${nested}`}>
          <MD text={ev.text ?? ''} />
        </div>
      );
    case 'thinking':
      return <div className={`row-thinking${nested}`}>{ev.text}</div>;
    case 'tool': {
      const d = describeTool(ev.toolName!, ev.input);
      const Icon = toolIcon(ev.toolName!);
      const pending = !result && running;
      const file = fileOf(ev.toolName!, ev.input);
      return (
        <div className={`row-tool${nested} ${result?.isError ? 'failed' : ''}`}>
          <div className="row-tool-head">
            <button onClick={() => setOpen(!open)}>
              <ChevronRight size={13} className={`chev ${open ? 'open' : ''}`} />
              <Icon size={14} />
              <b>{d.label}</b>
              <span>{d.detail}</span>
              {pending && <i className="spin" />}
              {result?.isError && <TriangleAlert size={13} className="warn" />}
            </button>
            {file && result && !result.isError && (
              <button className="icon-btn ghost tool-open" onClick={() => openPreview(file)} title={`Read ${file.split('/').pop()}`}>
                <Eye size={13} />
              </button>
            )}
          </div>
          {open && (
            <div className="tool-detail">
              <pre>{typeof ev.input === 'string' ? ev.input : JSON.stringify(ev.input, null, 2)}</pre>
              {result && <pre className="out">{result.text || '(no output)'}</pre>}
            </div>
          )}
        </div>
      );
    }
    case 'error':
      return (
        <div className="msg-error">
          <TriangleAlert size={15} />
          <span>{ev.text}</span>
        </div>
      );
    case 'result':
      return (
        <div className={`row-end ${ev.isError ? 'bad' : ''}`}>
          <span>
            {ev.text} · {new Date(ev.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
          </span>
        </div>
      );
    default:
      return null;
  }
}

/** Your verdict on a finished worker's result. It goes into the track record Chief picks models
 *  from, and always stands over Chief's own. Clicking the chosen one again clears it. */
function Verdict({ agentId, outcome }: { agentId: string; outcome?: Outcome }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  if (!outcome) return null;
  const mine = outcome.by === 'user' ? outcome.verdict : undefined;
  const send = (verdict: 'good' | 'bad' | null, why?: string) =>
    api('POST', `/agents/${agentId}/verdict`, { verdict, reason: why })
      .then(() => {
        setErr('');
        setAsking(false);
        setReason('');
      })
      .catch((e) => setErr(String(e.message ?? e)));
  return (
    <div className="verdict">
      <span className="verdict-q">How was this result?</span>
      <button className={`btn small ${mine === 'good' ? 'on good' : ''}`} onClick={() => send(mine === 'good' ? null : 'good')} title="Good result: Chief will favour this model for this kind of job">
        <ThumbsUp size={13} /> Good
      </button>
      <button
        className={`btn small ${mine === 'bad' ? 'on bad' : ''}`}
        onClick={() => (mine === 'bad' ? send(null) : setAsking(true))}
        title="Not good: Chief will steer away from this model for this kind of job"
      >
        <ThumbsDown size={13} /> Not good
      </button>
      {outcome.verdict && outcome.by === 'chief' && (
        <span className="verdict-chief">
          Chief rated it {outcome.verdict === 'good' ? 'good' : 'not good'}
          {outcome.reason ? `: ${outcome.reason}` : ''}
        </span>
      )}
      {mine === 'bad' && outcome.reason && <span className="verdict-chief">{outcome.reason}</span>}
      {asking && (
        <form
          className="verdict-why"
          onSubmit={(e) => {
            e.preventDefault();
            send('bad', reason);
          }}
        >
          <input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="What was wrong? (optional)" maxLength={200} />
          <button className="btn small" type="submit">
            Save
          </button>
          <button className="btn small ghost" type="button" onClick={() => setAsking(false)}>
            Cancel
          </button>
        </form>
      )}
      {err && <span className="verdict-err">{err}</span>}
    </div>
  );
}

/** The Markdown or text file a Read, Write or Edit step worked on, to open in the preview. */
function fileOf(tool: string, input: unknown): string | null {
  if (!['Read', 'Write', 'Edit', 'MultiEdit'].includes(tool)) return null;
  const p = (input as any)?.file_path;
  return typeof p === 'string' && /^(\/|~\/)/.test(p) && previewKind(p) ? p : null;
}
