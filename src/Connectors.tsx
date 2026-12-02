import { useEffect, useState } from 'react';
import { ChevronRight, Plus, RefreshCw, Trash2 } from 'lucide-react';
import type { AppState, ConnectorMode, ConnectorSummary, ConnectorToolInfo, ToolClass } from '../shared/types';
import { api } from './store';

const SOURCE: Record<ConnectorSummary['sources'][number], string> = { chatgpt: 'ChatGPT', codex: 'Codex', claude: 'Claude', custom: 'Your server' };
const MODES: [ConnectorMode, string][] = [
  ['off', 'Off'],
  ['read', 'Read'],
  ['edit', 'Read + changes'],
];
const CLS: [ToolClass, string][] = [
  ['read', 'Runs'],
  ['ask', 'Asks you'],
  ['never', 'Never'],
];

/** Settings › Connectors: every connector Chief found on the user's Claude and ChatGPT accounts and
 *  their own MCP servers, each off, read-only, or read + changes (each change asks first). */
export function ConnectorSettings({ app, lookOnOpen }: { app: AppState; lookOnOpen?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [filter, setFilter] = useState('');
  const list = app.connectorCatalog ?? [];
  const shown = list.filter((c) => !filter || c.name.toLowerCase().includes(filter.toLowerCase()));
  const refresh = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await api('POST', '/connectors/refresh');
      if (r?.codex) setErr(`Couldn’t read your ChatGPT apps through Codex: ${r.codex}`);
    } catch (e: any) {
      setErr(e.message);
    }
    setBusy(false);
  };
  // Setup's step looks again when it opens: you may have just signed in to Claude or Codex.
  useEffect(() => {
    if (lookOnOpen && !app.mock) void refresh();
  }, []);
  return (
    <>
      <h3>Connectors</h3>
      <p className="hint">
        The apps connected to your Claude and ChatGPT accounts, and MCP servers you add here. Off by default. <b>Read</b> lets Chief and the agents it picks read them; <b>Read + changes</b> also lets
        an agent change things, and each change waits for your OK. ChatGPT apps and your own servers work with every agent (Claude, Codex or local); a connector that’s only on Claude works only in
        Claude agents. Changes here apply right away.
      </p>
      <div className="connector-tools-bar">
        {list.length > 8 && <input className="connector-filter" placeholder="Find a connector…" value={filter} onChange={(e) => setFilter(e.target.value)} />}
        <button className="btn small" disabled={busy} onClick={refresh}>
          <RefreshCw size={12} className={busy ? 'spin' : ''} /> {busy ? 'Looking…' : 'Look again'}
        </button>
      </div>
      {err && <p className="hint err">{err}</p>}
      {!!list.length && !busy && keptNote(app) && <p className="hint">{keptNote(app)}</p>}
      {!list.length ? (
        <p className="hint">{app.mock ? 'Demo mode has no connectors.' : busy ? 'Looking for the apps on your Claude and ChatGPT accounts…' : emptyNote(app)}</p>
      ) : (
        <div className="connectors">
          {shown.map((c) => (
            <ConnectorRow key={c.id} c={c} />
          ))}
        </div>
      )}
      <AddServer />
    </>
  );
}

function ConnectorRow({ c }: { c: ConnectorSummary }) {
  const [open, setOpen] = useState(false);
  const [tools, setTools] = useState<ConnectorToolInfo[] | null>(null);
  const [err, setErr] = useState('');
  const load = async () => {
    try {
      const r = await fetch(`/api/connectors/${encodeURIComponent(c.id)}/tools`).then((x) => x.json());
      if (r.error) throw new Error(r.error);
      setTools(r.tools);
    } catch (e: any) {
      setErr(e.message);
    }
  };
  useEffect(() => {
    if (open) void load();
    // Reload when the counts change (a tool was moved).
  }, [open, c.counts.read, c.counts.ask, c.counts.never]);
  const set = async (body: object) => {
    setErr('');
    try {
      await api('POST', `/connectors/${encodeURIComponent(c.id)}`, body);
    } catch (e: any) {
      setErr(e.message);
    }
  };
  const remove = async () => {
    if (!c.customId || !confirm(`Remove ${c.name}? Agents won’t be able to use it any more.`)) return;
    try {
      await api('DELETE', `/connectors/servers/${c.customId}`);
    } catch (e: any) {
      setErr(e.message);
    }
  };
  return (
    <div className={`connector-row ${c.mode !== 'off' ? 'on' : ''}`}>
      <div className="connector-head">
        <button className="connector-name" onClick={() => setOpen(!open)} aria-expanded={open}>
          <ChevronRight size={12} className={`chev ${open ? 'open' : ''}`} />
          <b>{c.name}</b>
          <small>
            {c.sources.map((s) => SOURCE[s]).join(' · ')}
            {c.route === 'claude' && ' · Claude agents only'}
            {` · ${c.counts.read} read · ${c.counts.ask} ask · ${c.counts.never} never`}
          </small>
        </button>
        <div className="seg connector-mode">
          {MODES.map(([m, label]) => (
            <button key={m} className={c.mode === m ? 'on' : ''} onClick={() => set({ mode: m })}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {c.error && <p className="hint err">{c.error}</p>}
      {err && <p className="hint err">{err}</p>}
      {open && (
        <div className="connector-body">
          <p className="hint">
            Chief sorted these from what each tool says about itself (or its name). <b>Runs</b>: reads, no question asked. <b>Asks you</b>: each use waits for your OK. <b>Never</b>: not available to
            anyone. Move any of them.
          </p>
          {!tools ? (
            <p className="hint">Loading…</p>
          ) : (
            (['read', 'ask', 'never'] as ToolClass[]).map((g) => {
              const inGroup = tools.filter((t) => t.cls === g);
              if (!inGroup.length) return null;
              return (
                <div key={g} className="tool-group">
                  <div className="tool-group-title">{CLS.find(([k]) => k === g)![1]}</div>
                  {inGroup.map((t) => (
                    <div key={t.name} className="tool-line">
                      <span className="tool-name" title={t.description}>
                        {t.name}
                        {t.cls !== t.auto && <em> (moved)</em>}
                      </span>
                      <select value={t.cls} onChange={(e) => set({ tool: t.name, cls: e.target.value })} aria-label={`Where ${t.name} goes`}>
                        {CLS.map(([k, label]) => (
                          <option key={k} value={k}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              );
            })
          )}
          {c.customId && (
            <button className="btn ghost small" onClick={remove}>
              <Trash2 size={12} /> Remove this server
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function AddServer() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const add = async () => {
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const r = await api('POST', '/connectors/servers', { name, url, token });
      setMsg(`Connected: ${r.tools} tools. It starts off; choose Read or Read + changes above.`);
      setName('');
      setUrl('');
      setToken('');
    } catch (e: any) {
      setErr(e.message);
    }
    setBusy(false);
  };
  if (!open)
    return (
      <button className="btn ghost small add-server" onClick={() => setOpen(true)}>
        <Plus size={12} /> Add your own MCP server
      </button>
    );
  return (
    <div className="add-server-form">
      <p className="hint">An MCP server that speaks HTTP: an address (https, or http on this Mac or your tailnet) and, if it needs one, a token. The token is kept in your Mac’s Keychain.</p>
      <label className="field">
        <span>Name</span>
        <input value={name} placeholder="Company wiki" onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field">
        <span>Address</span>
        <input value={url} placeholder="https://mcp.example.com/mcp" onChange={(e) => setUrl(e.target.value)} />
      </label>
      <label className="field">
        <span>Token (optional)</span>
        <input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
      </label>
      <div className="approval-actions">
        <button className="btn primary small" disabled={busy || !name.trim() || !url.trim()} onClick={add}>
          {busy ? 'Connecting…' : 'Connect'}
        </button>
        <button className="btn small" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      {msg && <p className="hint">{msg}</p>}
      {err && <p className="hint err">{err}</p>}
    </div>
  );
}

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const day = (t: number) => (new Date(t).toDateString() === new Date().toDateString() ? clock(t) : `${new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${clock(t)}`);

/** The last look listed no claude.ai connectors, so Chief shows the ones it listed before. */
function keptNote(app: AppState): string {
  const look = app.connectorLook;
  if (!look?.keptFrom || look.claudeAi) return '';
  return `At ${clock(look.at)}, Claude Code didn’t list your claude.ai connectors, so these are the ones it listed at ${day(look.keptFrom)}. If a Claude agent can’t use one, sign in to Claude again (Settings › AI accounts), then press Look again.`;
}

/** Why the list is empty, from what the last look found. */
function emptyNote(app: AppState): string {
  const look = app.connectorLook;
  const claudeReady = app.health.claude?.installed && app.health.claude?.loggedIn;
  if (claudeReady && look?.retrying) return 'Claude Code hasn’t listed your claude.ai connectors yet. They can take a moment to load after you sign in, so Chief looks again shortly.';
  if (claudeReady && look)
    return `At ${clock(look.at)}, Claude Code listed no claude.ai connectors, after a few tries. Check they’re connected on claude.ai (Settings › Connectors), then press Look again.`;
  return 'No connectors found yet. Connect apps on claude.ai or in ChatGPT, then press Look again.';
}
