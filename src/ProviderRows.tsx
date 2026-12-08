import { useEffect, useState } from 'react';
import { Download, ExternalLink, KeyRound, Terminal } from 'lucide-react';
import type { AppState, ProviderHealth, RealProvider, Settings } from '../shared/types';
import { ALL_PROVIDERS, PROVIDER_LABEL } from '../shared/models';
import { ACP_INFO, isAcpId, type AcpId } from '../shared/acp';
import { api } from './store';
import { usageText, windowsFor } from '../shared/usage';

type Kind = RealProvider;
const NAMES: Record<Kind, string> = {
  claude: 'Claude (Claude Code)',
  codex: 'OpenAI (Codex)',
  local: 'Local models (LM Studio)',
  openrouter: 'OpenRouter (pay per use)',
  stav: 'Stav (pay per use)',
  opencode: 'OpenCode (free models)',
  cline: 'Cline (free models)',
};

const fmtTime = (t: number) => {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(':00', '').replace(' ', '').toLowerCase();
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
};

function Detail({ text, ok }: { text: string; ok: boolean }) {
  const parts = text.split('`');
  return <span className={`provider-detail ${ok ? 'ok' : ''}`}>{parts.map((p, i) => (i % 2 ? <code key={i}>{p}</code> : p))}</span>;
}

/** Settings › AI accounts › Subscriptions: one row per way Chief runs agents. A ready one can be paused;
 *  one that isn't ready shows the one thing to do next, as a button. */
export function ProviderRows({ app, s, save }: { app: AppState; s: Settings; save: (b: Partial<Settings>) => void }) {
  return (
    <div className="providers">
      {ALL_PROVIDERS.map((k) => {
        // A server older than this screen doesn't report every provider yet.
        const h = app.health[k] ?? { installed: false, loggedIn: false, version: '', detail: 'Restart Chief to use this' };
        const lim = app.limits?.[k];
        const limited = !!lim && lim.until > Date.now();
        const ok = h.installed && h.loggedIn;
        const paused = !!s.paused?.[k];
        return (
          <div key={k} className="provider-row">
            <i className={`dot ${limited ? 'dot-warn' : ok ? 'dot-ok' : 'dot-off'}`} />
            <div className="grow">
              <b>
                {NAMES[k]}
                {paused && <span className="paused-tag">{k === 'local' && !(h.loaded?.length ?? 0) ? 'Stopped' : 'Paused'}</span>}
              </b>
              <span>{h.version || '—'}</span>
            </div>
            {/* Pausing only means something for one that's ready (or already paused, to resume it). */}
            {(ok || paused) && (
              <button
                className={`btn small ${paused ? 'primary' : 'ghost'}`}
                title={paused ? 'Let Chief use it again' : 'Stop giving it new work, without disconnecting it'}
                onClick={() => save({ paused: { ...s.paused, [k]: !paused } })}
              >
                {paused ? 'Resume' : 'Pause'}
              </button>
            )}
            {k === 'local' && (h.loaded?.length ?? 0) > 0 && <StopLocal app={app} h={h} />}
            {limited ? (
              <span className="provider-limit" title={lim.message}>
                Usage limit reached · {lim.known ? 'resets' : 'tries again'} {fmtTime(lim.until)}
                <button className="btn ghost small" onClick={() => api('POST', `/limits/${k}/clear`)}>
                  Try now
                </button>
              </span>
            ) : ok ? (
              <Detail text={usageText(windowsFor(app, k)) ? `${h.detail} · Used: ${usageText(windowsFor(app, k))}` : h.detail} ok />
            ) : (
              <NextStep kind={k} h={h} mock={!!app.mock} />
            )}
          </div>
        );
      })}
    </div>
  );
}

/** What to do to get one that isn't ready going. */
function NextStep({ kind, h, mock }: { kind: Kind; h: ProviderHealth; mock: boolean }) {
  if (kind === 'claude' || kind === 'codex') return <TerminalStep kind={kind} h={h} mock={mock} />;
  if (isAcpId(kind)) return <AcpStep id={kind} h={h} mock={mock} />;
  if (kind === 'local')
    return (
      <span className="provider-next">
        <span className="provider-detail">{h.installed ? 'LM Studio has no models yet. Open it and download one; Chief finds it.' : 'Free models that run on this computer.'}</span>
        {!h.installed && (
          <a className="btn small primary" href="https://lmstudio.ai" target="_blank" rel="noreferrer">
            Get LM Studio <ExternalLink size={12} />
          </a>
        )}
      </span>
    );
  return (
    <span className="provider-next">
      <span className="provider-detail">Needs a key with credit.</span>
      <button className="btn small primary" onClick={() => document.getElementById(`${kind}-setup`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
        <KeyRound size={12} /> Add a key
      </button>
    </span>
  );
}

/** Install, update or sign in to Claude Code or Codex: opens Terminal with the official command, and
 *  Chief looks again every few seconds until it's ready. */
function TerminalStep({ kind, h, mock }: { kind: 'claude' | 'codex'; h: ProviderHealth; mock: boolean }) {
  const [sent, setSent] = useState<{ command: string; opened: boolean; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const todo = !h.installed ? 'install' : h.outdated ? 'update' : 'login';
  const label = { install: 'Install', update: 'Update', login: 'Sign in' }[todo];
  useEffect(() => {
    if (!sent?.opened) return;
    const t = setInterval(() => void fetch('/api/health?quick=1', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }), 4000);
    return () => clearInterval(t);
  }, [sent]);
  useEffect(() => setSent(null), [todo]);
  const run = async () => {
    setBusy(true);
    try {
      setSent(await api('POST', '/setup/terminal', { action: `${kind}-${todo}` }));
    } catch (e: any) {
      setSent({ command: '', opened: false, error: e.message });
    }
    setBusy(false);
  };
  const what = !h.installed ? 'Not installed' : h.outdated ? 'Needs an update' : 'Not signed in';
  return (
    <span className="provider-next">
      <span className="provider-detail">
        {sent?.error ??
          (sent?.opened ? (
            'Follow the steps in Terminal; this turns green when it’s done.'
          ) : sent ? (
            <>
              Run this in Terminal: <code>{sent.command}</code>
            </>
          ) : (
            what
          ))}
      </span>
      {!sent?.opened && (
        <button
          className="btn small primary"
          disabled={busy || mock}
          onClick={run}
          title={todo === 'login' ? 'Opens Terminal, then your browser to sign in' : 'Opens Terminal and runs the official installer'}
        >
          <Terminal size={12} /> {label}
        </button>
      )}
    </span>
  );
}

function StopLocal({ app, h }: { app: AppState; h: ProviderHealth }) {
  return (
    <button
      className="btn ghost small"
      title="Pause it, stop local agents, unload the model and stop LM Studio’s server to free memory"
      onClick={async () => {
        const running = app.agents.filter((a) => a.role === 'worker' && a.provider === 'local' && (a.status === 'running' || a.status === 'queued')).length;
        if (
          !confirm(
            `Stop the local model? Chief pauses it, ${running ? `stops ${running} local agent${running > 1 ? 's' : ''}, ` : ''}unloads ${h.loaded!.join(', ')} from LM Studio and stops LM Studio’s server to free memory. Resume loads it again when it’s next needed.`,
          )
        )
          return;
        try {
          await api('POST', '/local/stop', {});
        } catch (e: any) {
          alert(e.message);
        }
      }}
    >
      Stop
    </button>
  );
}

/** OpenCode, Cline: Set up downloads Chief's pinned copy (once) into Chief's folder. One that needs an
 *  account then shows Sign in, which gives a code to enter on the agent's own sign-in page. */
function AcpStep({ id, h, mock }: { id: AcpId; h: ProviderHealth; mock: boolean }) {
  const info = ACP_INFO[id];
  const name = PROVIDER_LABEL[id];
  const [busy, setBusy] = useState<'' | 'setup' | 'signin'>('');
  const [err, setErr] = useState('');
  const [code, setCode] = useState<{ code: string; url: string } | null>(null);
  useEffect(() => {
    if (!code) return;
    const t = setInterval(() => void fetch('/api/health?quick=1', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }), 4000);
    return () => clearInterval(t);
  }, [code]);
  useEffect(() => setCode(null), [h.needsSignIn]);
  const call = async (what: 'setup' | 'signin') => {
    setBusy(what);
    setErr('');
    try {
      const r = await api('POST', `/acp/${id}/${what}`, {});
      if (what === 'signin') setCode(r);
    } catch (e: any) {
      setErr(e.message);
    }
    setBusy('');
  };
  if (h.installed && h.needsSignIn)
    return (
      <span className="provider-next">
        <span className="provider-detail">
          {err ||
            (code ? (
              <>
                Enter <code>{code.code}</code> on{' '}
                <a href={code.url} target="_blank" rel="noreferrer">
                  {name}’s sign-in page
                </a>
                ; this turns green when it’s done.
              </>
            ) : busy ? (
              `Asking ${name} for a sign-in code…`
            ) : (
              'Not signed in'
            ))}
        </span>
        {!code && (
          <button className="btn small primary" disabled={!!busy || mock} onClick={() => call('signin')} title={`Gives you a code to enter on ${name}’s sign-in page`}>
            <KeyRound size={12} /> Sign in
          </button>
        )}
      </span>
    );
  return (
    <span className="provider-next">
      <span className="provider-detail">{err || (busy ? `Downloading ${name} (${info.download}, once)…` : h.installed ? h.detail : info.blurb)}</span>
      <button className="btn small primary" disabled={!!busy || mock} onClick={() => call('setup')} title={`Downloads ${name} into Chief’s folder. Nothing else on this Mac changes.`}>
        <Download size={12} /> {h.installed ? 'Set up again' : 'Set up'}
      </button>
    </span>
  );
}
