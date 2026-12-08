import { inView } from './bits';
import { useState } from 'react';
import { Check, ChevronRight, Pencil, ShieldAlert, X } from 'lucide-react';
import type { AppState, Approval } from '../shared/types';
import { editFields, editKind } from '../shared/approvalEdit';
import { isAcpId } from '../shared/acp';
import { api, useNow } from './store';

/** Agents waiting for the user's yes, and (folded away, in Mission control) the recent answers. */
export function Approvals({ app, projectId, agentId, onOpenAgent }: { app: AppState; projectId?: string | null; agentId?: string; onOpenAgent?: (id: string) => void }) {
  const pending = app.approvals.filter((a) => a.status === 'pending' && inView(a.projectId, projectId ?? null) && (!agentId || a.agentId === agentId));
  const answered = agentId ? [] : app.approvals.filter((a) => a.status !== 'pending' && inView(a.projectId, projectId ?? null));
  const now = useNow(pending.length > 0, 15_000);
  if (!pending.length && !answered.length) return null;
  return (
    <section className="approvals">
      {pending.length > 0 && !agentId && (
        <h3 className="approvals-title">
          <ShieldAlert size={13} /> Waiting for you
        </h3>
      )}
      {pending.map((a) => (
        <Card key={a.id} a={a} app={app} now={now} showAgent={!agentId} onOpenAgent={onOpenAgent} />
      ))}
      {answered.length > 0 && (
        <details className="approvals-past">
          <summary>Recent answers</summary>
          <ApprovalHistory list={answered} />
        </details>
      )}
    </section>
  );
}

function Card({ a, app, now, showAgent, onOpenAgent }: { a: Approval; app: AppState; now: number; showAgent: boolean; onOpenAgent?: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const agent = app.agents.find((x) => x.id === a.agentId);
  // An ACP agent runs a step only as it asked for it: no changing it first.
  const kind = isAcpId(agent?.provider) ? null : editKind(a.tool, a.input);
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
      {airtable(a) && (
        <div className="approval-email">
          {((a.input as any).records as any[]).slice(0, 5).map((r, i) => (
            <p key={i}>
              {r.id && <b>{r.id} </b>}
              {Object.entries(r.fields ?? {})
                .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
                .join(' · ')}
            </p>
          ))}
          {(a.input as any).records.length > 5 && <p>… and {(a.input as any).records.length - 5} more</p>}
        </div>
      )}
      {patch(a) && (
        <div className="approval-email">
          {((a.input as any).files as string[]).map((f) => (
            <p key={f}>{f}</p>
          ))}
        </div>
      )}
      {open && <pre className="approval-input">{patch(a) ? (a.input as any).patch : typeof a.input === 'string' ? a.input : JSON.stringify(a.input, null, 2)}</pre>}
      {editing ? (
        <EditForm a={a} onCancel={() => setEditing(false)} />
      ) : (
        <div className="approval-actions">
          <button className="btn primary small" disabled={busy} onClick={() => answer('approve')}>
            <Check size={12} /> Approve
          </button>
          {kind && (
            <button className="btn small" disabled={busy} title="Change what it will do, then approve" onClick={() => setEditing(true)}>
              <Pencil size={12} /> Edit
            </button>
          )}
          <button className="btn small" disabled={busy} onClick={() => answer('deny')}>
            <X size={12} /> Decline
          </button>
          {project &&
            !a.tool.startsWith('mcp__claude_ai_') &&
            !a.tool.startsWith('connector:') &&
            !a.tool.startsWith('n8n') &&
            a.tool !== 'browser:upload' &&
            a.tool !== 'browser:secret' &&
            !a.tool.startsWith('browser:chrome-') && (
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
              title="Approve, and let this workflow run without asking from now on (change it in Settings › Bots and n8n)"
              onClick={() => confirm(`Approve now, and let “${a.tool.slice(4)}” run without asking from now on?\n\nYou can change it back in Settings › Bots and n8n.`) && answer('approve', true)}
            >
              Always allow this workflow
            </button>
          )}
        </div>
      )}
      {err && <p className="hint err">{err}</p>}
    </div>
  );
}

/** Change the step before approving it: a form for emails, commands, file content and n8n inputs,
 *  raw JSON for anything else. An edit that makes the step riskier asks for a second click. */
function EditForm({ a, onCancel }: { a: Approval; onCancel: () => void }) {
  const input = (a.input ?? {}) as Record<string, any>;
  const kind = editKind(a.tool, input)!;
  const fields = editFields(kind, a.tool, input);
  const show = (v: any, json?: boolean) => (json ? JSON.stringify(v ?? {}, null, 2) : Array.isArray(v) ? v.join(', ') : v == null ? '' : String(v));
  const [vals, setVals] = useState<Record<string, string>>(() =>
    kind === 'json' ? { _json: JSON.stringify(input, null, 2) } : Object.fromEntries(fields.map((f) => [f.key, show(input[f.key], f.json)])),
  );
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [risk, setRisk] = useState<{ reason: string; edited: unknown } | null>(null);

  const build = (): unknown => {
    if (kind === 'json') {
      try {
        const v = JSON.parse(vals._json);
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
        return v;
      } catch {
        throw new Error('That isn’t valid JSON (it should be an object, in { }).');
      }
    }
    const out: Record<string, unknown> = {};
    for (const f of fields) {
      if (!f.json) out[f.key] = vals[f.key];
      else if (vals[f.key].trim()) {
        try {
          out[f.key] = JSON.parse(vals[f.key]);
        } catch {
          throw new Error(`${f.label} isn’t valid JSON.`);
        }
      }
    }
    return out;
  };
  const send = async (edited: unknown, confirm = false) => {
    setBusy(true);
    setErr('');
    try {
      const r = await api('POST', `/approvals/${a.id}`, { decision: 'approve', input: edited, confirm });
      if (r?.confirm) {
        setRisk({ reason: r.confirm, edited });
        setBusy(false);
      }
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };
  const submit = () => {
    try {
      void send(build());
    } catch (e: any) {
      setErr(e.message);
    }
  };

  if (risk)
    return (
      <div className="approval-edit">
        <p className="approval-risk">
          <ShieldAlert size={13} /> Your change makes this riskier: {risk.reason}. Approve it anyway?
        </p>
        <div className="approval-actions">
          <button className="btn primary small" disabled={busy} onClick={() => send(risk.edited, true)}>
            <Check size={12} /> Yes, approve with changes
          </button>
          <button className="btn small" disabled={busy} onClick={() => setRisk(null)}>
            Back to editing
          </button>
        </div>
        {err && <p className="hint err">{err}</p>}
      </div>
    );
  return (
    <div className="approval-edit">
      {kind === 'json' ? (
        <label className="approval-field">
          <span>What it will run (JSON)</span>
          <textarea rows={8} spellCheck={false} className="mono" value={vals._json} onChange={(e) => setVals({ _json: e.target.value })} />
        </label>
      ) : (
        fields.map((f) => (
          <label key={f.key} className="approval-field">
            <span>{f.label}</span>
            {f.multiline ? (
              <textarea
                rows={f.json ? 4 : f.key === 'command' ? 3 : 6}
                spellCheck={!f.json && f.key !== 'command'}
                className={f.json || f.key === 'command' ? 'mono' : ''}
                value={vals[f.key]}
                onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })}
              />
            ) : (
              <input value={vals[f.key]} placeholder={f.list ? 'name@example.com, …' : ''} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} />
            )}
          </label>
        ))
      )}
      <div className="approval-actions">
        <button className="btn primary small" disabled={busy} onClick={submit}>
          <Check size={12} /> Approve with changes
        </button>
        <button className="btn small" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
      {err && <p className="hint err">{err}</p>}
    </div>
  );
}

/** The last answers, with what changed when a step was approved with changes. */
export function ApprovalHistory({ list }: { list: Approval[] }) {
  const done = list
    .filter((a) => a.status !== 'pending')
    .slice(-12)
    .reverse();
  if (!done.length) return null;
  const label = (a: Approval) =>
    a.status === 'approved'
      ? a.editNote
        ? 'Approved with changes'
        : a.always
          ? 'Approved, always'
          : 'Approved'
      : a.status === 'denied'
        ? 'Declined'
        : a.decidedBy === 'timeout'
          ? 'No answer, skipped'
          : 'Cancelled';
  return (
    <div className="approval-history">
      {done.map((a) => (
        <div key={a.id} className="approval-past">
          <div className="approval-past-head">
            <span className={`approval-tag ${a.status}${a.editNote ? ' edited' : ''}`}>{label(a)}</span>
            <span className="approval-past-what">{a.summary}</span>
            <span className="approval-past-when">{new Date(a.decidedAt ?? a.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
          </div>
          {a.editNote && <BeforeAfter before={a.input} after={a.editedInput} />}
        </div>
      ))}
    </div>
  );
}

function BeforeAfter({ before, after }: { before: unknown; after: unknown }) {
  const b = (before ?? {}) as Record<string, unknown>;
  const n = (after ?? {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' ? v : Array.isArray(v) ? v.join(', ') : v == null ? '(none)' : JSON.stringify(v, null, 1));
  const keys = [...new Set([...Object.keys(b), ...Object.keys(n)])].filter((k) => JSON.stringify(b[k]) !== JSON.stringify(n[k]));
  return (
    <div className="before-after">
      {keys.map((k) => (
        <div key={k} className="ba-row">
          <span className="ba-key">{k}</span>
          <del>{text(b[k])}</del>
          <ins>{text(n[k])}</ins>
        </div>
      ))}
    </div>
  );
}

/** Airtable records being added or changed: show the values, not just JSON. */
/** A Codex patch: every file that needs the OK is listed on the card, not only under Details. */
const patch = (a: Approval) => a.tool === 'apply_patch' && Array.isArray((a.input as any)?.files);
const airtable = (a: Approval) => /^(mcp__claude_ai_Airtable__|connector:airtable:)(create|update)_records_for_table$/.test(a.tool) && Array.isArray((a.input as any)?.records);
/** Outgoing email: show what will be sent, not just JSON. */
const email = (a: Approval) => /^mcp__claude_ai_Gmail__(send_message|reply|forward)$/.test(a.tool) && !!a.input && !(a.input as any).draftId;
const stripHtml = (h: string) =>
  h
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .trim();
