import { inView } from './bits';
import { useState } from 'react';
import { Check, ChevronRight, ShieldAlert, X } from 'lucide-react';
import type { AppState, Approval } from '../shared/types';
import { api, useNow } from './store';

/** Agents waiting for the user's yes. */
export function Approvals({ app, projectId, agentId, onOpenAgent }: { app: AppState; projectId?: string | null; agentId?: string; onOpenAgent?: (id: string) => void }) {
  const pending = app.approvals.filter((a) => a.status === 'pending' && inView(a.projectId, projectId ?? null) && (!agentId || a.agentId === agentId));
  const now = useNow(pending.length > 0, 15_000);
  if (!pending.length) return null;
  return (
    <section className="approvals">
      {!agentId && (
        <h3 className="approvals-title">
          <ShieldAlert size={13} /> Waiting for you
        </h3>
      )}
      {pending.map((a) => (
        <Card key={a.id} a={a} app={app} now={now} showAgent={!agentId} onOpenAgent={onOpenAgent} />
      ))}
    </section>
  );
}

function Card({ a, app, now, showAgent, onOpenAgent }: { a: Approval; app: AppState; now: number; showAgent: boolean; onOpenAgent?: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const agent = app.agents.find((x) => x.id === a.agentId);
  const project = app.projects.find((p) => p.id === a.projectId);
  const mins = Math.max(0, Math.ceil((a.expiresAt - now) / 60_000));
  const answer = async (decision: 'approve' | 'deny', always = false) => {
    setBusy(true);
    setErr('');
    try {
      await api('POST', `/approvals/${a.id}`, { decision, always });
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };
  return (
    <div className="approval">
      <div className="approval-what">{a.summary}</div>
      <div className="approval-why">
        {a.reason}
        {showAgent && agent && (
          <>
            {' · '}
            <button className="link" onClick={() => onOpenAgent?.(agent.id)}>
              {agent.name}
            </button>
          </>
        )}
        {project && ` · ${project.name}`}
        {` · skipped in ${mins} min if you don’t answer`}
      </div>
      <button className="approval-more" onClick={() => setOpen(!open)}>
        <ChevronRight size={12} className={`chev ${open ? 'open' : ''}`} /> Details
      </button>
      {email(a) && (
        <div className="approval-email">
          {(a.input as any).subject && <b>{(a.input as any).subject}</b>}
          <p>{(a.input as any).body ?? (a.input as any).forwardText ?? stripHtml((a.input as any).htmlBody ?? '')}</p>
        </div>
      )}
      {open && <pre className="approval-input">{typeof a.input === 'string' ? a.input : JSON.stringify(a.input, null, 2)}</pre>}
      <div className="approval-actions">
        <button className="btn primary small" disabled={busy} onClick={() => answer('approve')}>
          <Check size={12} /> Approve
        </button>
        <button className="btn small" disabled={busy} onClick={() => answer('deny')}>
          <X size={12} /> Decline
        </button>
        {project && !a.tool.startsWith('mcp__claude_ai_') && !a.tool.startsWith('n8n') && (
          <button
            className="btn ghost small"
            disabled={busy}
            title={`Approve, and never ask again for exactly this in ${project.name}`}
            onClick={() => confirm(`Approve now and always allow exactly this in “${project.name}”?\n\n${a.summary}`) && answer('approve', true)}
          >
            Always allow here
          </button>
        )}
        {a.tool.startsWith('n8n:') && (
          <button
            className="btn ghost small"
            disabled={busy}
            title="Approve, and let this workflow run without asking from now on (change it in Settings › n8n)"
            onClick={() => confirm(`Approve now, and let “${a.tool.slice(4)}” run without asking from now on?\n\nYou can change it back in Settings › n8n.`) && answer('approve', true)}
          >
            Always allow this workflow
          </button>
        )}
      </div>
      {err && <p className="hint err">{err}</p>}
    </div>
  );
}

/** Outgoing email: show what will be sent, not just JSON. */
const email = (a: Approval) => /^mcp__claude_ai_Gmail__(send_message|reply|forward)$/.test(a.tool) && !!a.input && !(a.input as any).draftId;
const stripHtml = (h: string) => h.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n').replace(/<[^>]+>/g, '').trim();
