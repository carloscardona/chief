import { useState } from 'react';
import { Copy, RefreshCw, Workflow } from 'lucide-react';
import { N8N_EVENTS, type AppState, type N8nEvent, type N8nMode } from '../shared/types';
import { api } from './store';

const EVENT_LABEL: Record<N8nEvent, string> = {
  'agent.finished': 'An agent finished',
  'agent.failed': 'An agent failed',
  'approval.waiting': 'A step needs your OK',
  checkin: 'Check-ins',
  limit: 'A usage limit was reached',
  reminder: 'Reminders',
  'bot.failed': 'A bot’s message failed',
};

const MODES: [N8nMode, string][] = [
  ['ask', 'Asks first'],
  ['auto', 'Runs without asking'],
  ['off', 'Off'],
];

const when = (t: number) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Settings › n8n: Chief runs your n8n workflows, and sends its events to an n8n Webhook node. */
export function N8nSettings({ app }: { app: AppState }) {
  const n = app.n8n;
  const [url, setUrl] = useState(n.url ?? 'http://localhost:5678');
  const [token, setToken] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [evUrl, setEvUrl] = useState('');
  const [evOn, setEvOn] = useState<N8nEvent[] | null>(null);
  const [evNote, setEvNote] = useState('');
  const [secret, setSecret] = useState('');
  const [buildNote, setBuildNote] = useState('');
  const on = evOn ?? n.events.on;

  const run = async (path: string, body: object, done: (r: any) => string, setMsg: (s: string) => void) => {
    setMsg('');
    setBusy(true);
    try {
      const r = await api('POST', path, body);
      setMsg(done(r));
      return r as any;
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  };

  const connect = () =>
    run('/n8n', { url, token }, (r) => `Connected: ${r?.workflows ?? 0} workflow${r?.workflows === 1 ? '' : 's'} available to Chief.`, setNote).then((r) => r && setToken(''));
  const setMode = (id: string, mode: N8nMode) => run(`/n8n/workflows/${encodeURIComponent(id)}`, { mode }, () => '', setNote);
  const saveEvents = async () => {
    const r = await run('/n8n/events', { url: evUrl || undefined, on }, () => 'Saved.', setEvNote);
    if (r?.secret) setSecret(r.secret);
    if (r) {
      setEvUrl('');
      setEvOn(null);
    }
  };
  const toggle = (e: N8nEvent) => setEvOn(on.includes(e) ? on.filter((x) => x !== e) : [...on, e]);
  const recent = [...app.n8nOutbox].reverse().slice(0, 12);

  return (
    <>
      <h3>n8n</h3>
      <p className="hint">
        Connect n8n, the automation app on this Mac. Chief can then run the workflows you make available to it, reaching Slack, Sheets and anything else n8n connects to, and it can send its own events to an n8n workflow. n8n can’t approve, answer or change anything in Chief.
      </p>

      <div className="bot-hook">
        <b>Workflows Chief can run</b>
        {!n.configured ? (
          <p className="hint">
            In n8n, open <b>Settings › Instance-level MCP</b>, turn it on and copy the access token. Then, on each workflow Chief may use, turn on <b>Available in MCP</b> and publish it.
          </p>
        ) : (
          <p className="hint">
            Connected to {n.url}
            {n.checkedAt ? ` · checked ${when(n.checkedAt)}` : ''}. Workflows marked <b>Asks first</b> wait for your OK in the approvals inbox each time.
          </p>
        )}
        <input placeholder="n8n address" value={url} onChange={(e) => setUrl(e.target.value)} />
        <input type="password" placeholder={n.configured ? 'Access token (leave empty to keep)' : 'MCP access token from n8n'} value={token} onChange={(e) => setToken(e.target.value)} />
        <div className="bot-hook-btns">
          <button className="btn small" disabled={busy || (!token && !n.configured)} onClick={connect}>
            {n.configured ? 'Save' : 'Connect'}
          </button>
          {n.configured && (
            <>
              <button className="btn ghost small" disabled={busy} onClick={() => run('/n8n', { action: 'refresh' }, (r) => `Found ${r?.workflows ?? 0}.`, setNote)}>
                <RefreshCw size={12} /> Refresh
              </button>
              <button className="btn ghost small" disabled={busy} onClick={() => confirm('Disconnect n8n? Chief stops seeing its workflows.') && run('/n8n', { action: 'off' }, () => 'Disconnected.', setNote)}>
                Disconnect
              </button>
            </>
          )}
          {note && <span className="muted">{note}</span>}
        </div>
        {n.configured && n.error && <p className="hint warn">{n.error}</p>}
        {n.configured && (
          <div className="n8n-list">
            {n.workflows.length === 0 && <p className="hint">No workflows are available to Chief yet. In n8n, turn on “Available in MCP” on the ones it may use, then Refresh.</p>}
            {n.workflows.map((w) => (
              <div key={w.id} className="n8n-row">
                <Workflow size={14} />
                <div className="grow">
                  <span>{w.name}</span>
                  {!w.active && <small className="tag">not published</small>}
                  {w.builtByChief && <small className="tag">built by Chief</small>}
                  {w.description && <small className="muted n8n-desc">{w.description}</small>}
                </div>
                <select value={w.mode} disabled={busy} onChange={(e) => setMode(w.id, e.target.value as N8nMode)}>
                  {MODES.map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        )}
      </div>

      {n.configured && (
        <div className="bot-hook">
          <label className="n8n-switch">
            <input type="checkbox" checked={n.build} disabled={busy} onChange={(e) => run('/n8n', { action: 'build', on: e.target.checked }, () => '', setBuildNote)} />
            <b>Let Chief build and fix workflows</b>
          </label>
          <p className="hint">
            Chief hands the job to a Claude agent with n8n tools. It can create new workflows as unpublished drafts and keep refining them. Changing your existing workflows, test runs (their nodes really run) and publishing each wait for your OK. It can use your n8n credentials but never sees or creates them, and check-ins tell you about workflows that failed.
            {app.settings.approvals === 'off' && ' Needs approvals on (Settings › Safety).'}
          </p>
          {buildNote && <span className="muted">{buildNote}</span>}
          {n.built?.length ? (
            <p className="hint">
              Built so far: {n.built.slice(-6).map((b) => b.name).join(', ')}
              {n.built.length > 6 ? ` and ${n.built.length - 6} more` : ''}.
            </p>
          ) : null}
        </div>
      )}

      <div className="bot-hook">
        <b>Send Chief’s events to n8n</b>
        <p className="hint">
          Add a <b>Webhook</b> node to a workflow (method POST, authentication Header Auth), paste its production URL here and publish the workflow. {n.events.configured ? `Now sending to ${n.events.host}.` : 'Not set.'}
        </p>
        <input placeholder={n.events.configured ? 'New address (leave empty to keep)' : 'http://localhost:5678/webhook/…'} value={evUrl} onChange={(e) => setEvUrl(e.target.value)} />
        <div className="n8n-events">
          {N8N_EVENTS.map((e) => (
            <label key={e}>
              <input type="checkbox" checked={on.includes(e)} onChange={() => toggle(e)} /> {EVENT_LABEL[e]}
            </label>
          ))}
        </div>
        <div className="bot-hook-btns">
          <button className="btn small" disabled={busy || (!evUrl && !n.events.configured)} onClick={saveEvents}>
            Save
          </button>
          {n.events.configured && (
            <>
              <button className="btn ghost small" disabled={busy} onClick={() => run('/n8n/events', { action: 'test' }, () => 'Test sent: look for a new execution in n8n.', setEvNote)}>
                Send test
              </button>
              <button
                className="btn ghost small"
                disabled={busy}
                onClick={() => confirm('Make a new secret? Update the Header Auth credential in n8n with it.') && run('/n8n/events', { newSecret: true }, () => 'New secret made.', setEvNote).then((r) => r?.secret && setSecret(r.secret))}
              >
                New secret
              </button>
              <button className="btn ghost small" disabled={busy} onClick={() => confirm('Stop sending events to n8n?') && run('/n8n/events', { action: 'off' }, () => 'Stopped.', setEvNote)}>
                Remove
              </button>
            </>
          )}
          {evNote && <span className="muted">{evNote}</span>}
        </div>
        {secret && (
          <div className="bot-key">
            <p>
              In n8n, make a <b>Header Auth</b> credential with name <code>X-Chief-Secret</code> and this value, and use it on the Webhook node. Copy it now: it isn’t shown again.
            </p>
            <div className="bot-key-line">
              <code>{secret}</code>
              <button className="icon-btn ghost" title="Copy" onClick={() => navigator.clipboard?.writeText(secret).then(() => setEvNote('Copied.'))}>
                <Copy size={13} />
              </button>
            </div>
          </div>
        )}
        {n.events.failed ? <p className="hint warn">{n.events.failed} event{n.events.failed === 1 ? '' : 's'} couldn’t be sent{n.events.lastError ? ` (${n.events.lastError})` : ''}.</p> : null}
        {recent.length > 0 && (
          <div className="bot-log">
            {recent.map((d) => (
              <div key={d.id} title={d.lastError ?? ''}>
                <span className="muted">{when(d.at)}</span>
                <b>{EVENT_LABEL[d.event] ?? d.event}</b>
                <span className="grow">{String((d.payload as any)?.title ?? '').slice(0, 80)}</span>
                <span className={`bot-st ${d.status === 'sent' ? 'done' : d.status === 'failed' ? 'failed' : 'pending'}`}>{d.status === 'pending' ? (d.attempts ? 'retrying' : 'sending') : d.status}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
