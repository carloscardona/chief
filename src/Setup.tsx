import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, ExternalLink, Terminal, TriangleAlert } from 'lucide-react';
import type { AppState, ProviderHealth, Settings } from '../shared/types';
import { api } from './store';
import { Logo } from './bits';
import { AUTONOMY } from './Settings';
import { Field } from './bits';
import { ConnectorSettings } from './Connectors';
import { SUGGESTIONS } from './Chat';
import { PhoneChecklist } from './PhoneSetup';

const STEPS = ['Welcome', 'AI accounts', 'Safety', 'Connectors', 'Extras', 'Your phone', 'Done'] as const;
/** Steps you can pass by: they say "Optional", and their button reads "Skip for now" until you've
 *  changed something on them. */
const OPTIONAL = new Set<(typeof STEPS)[number]>(['Connectors', 'Extras', 'Your phone']);

/** First-run setup: the AI accounts Chief works with, how careful it is, connectors and extras.
 *  Every choice is also in Settings; "Run setup again" there brings this back. */
export function Setup({ app }: { app: AppState }) {
  const [step, setStep] = useState(0);
  const [commands, setCommands] = useState<Record<string, { command: string }>>({});
  useEffect(() => {
    fetch('/api/setup/actions')
      .then((r) => r.json())
      .then(setCommands)
      .catch(() => {});
  }, []);
  const [err, setErr] = useState('');
  const s = app.settings;
  const name = STEPS[step];
  // The settings as they were when this step opened, to tell "Skip for now" from "Continue".
  const [before, setBefore] = useState('');
  useEffect(() => setBefore(JSON.stringify(app.settings)), [step]);
  const changed = (before !== '' && before !== JSON.stringify(s)) || (name === 'Your phone' && app.remote.serving);
  const skippable = OPTIONAL.has(name) && !changed;
  const save = async (body: Partial<Settings>) => {
    setErr('');
    try {
      await api('POST', '/settings', body);
    } catch (e: any) {
      setErr(e.message);
    }
  };
  const finish = async (task?: string) => {
    await api('POST', '/setup/done', { done: true });
    if (task) await api('POST', '/chat', { text: task });
  };
  const ready = (h: ProviderHealth) => h.installed && h.loggedIn;
  const next = async () => {
    setErr('');
    // Only Codex is ready: Chief and its agents run there until Claude is set up.
    if (STEPS[step] === 'AI accounts' && !ready(app.health.claude) && ready(app.health.codex) && s.pmProvider === 'claude') await save({ pmProvider: 'codex', defaultWorkerProvider: 'codex' });
    setStep(step + 1);
  };

  return (
    <div className="setup">
      <div className="setup-card">
        <header className="setup-head">
          <Logo size={28} />
          <div className="setup-steps" aria-label={`Step ${step + 1} of ${STEPS.length}`}>
            {STEPS.map((n, i) => (
              <i key={n} className={i < step ? 'done' : i === step ? 'on' : ''} title={n} />
            ))}
          </div>
          <button className="btn ghost small" onClick={() => finish()} title="You can run setup again from Settings">
            Skip setup
          </button>
        </header>

        <div className="setup-body">
          {OPTIONAL.has(name) && <span className="setup-optional">Optional · you can skip this step</span>}
          {STEPS[step] === 'Welcome' && (
            <>
              <h1>Welcome to Chief</h1>
              <p>
                Chief is your project manager. You tell it what you’re working on, and it plans the work, puts AI agents on it and keeps you posted. It runs on this Mac, using your own Claude and
                ChatGPT subscriptions.
              </p>
              <p>A few quick steps: connect your AI accounts, choose how careful agents should be, and pick what Chief may read. Everything can be changed later in Settings.</p>
            </>
          )}

          {STEPS[step] === 'AI accounts' && (
            <>
              <h1>Your AI accounts</h1>
              <p>Chief’s agents run on Claude Code and Codex, using your own subscriptions. You need at least one; Claude is recommended.</p>
              <Account name="Claude Code" sub="Your Claude Pro or Max plan" h={app.health.claude} kind="claude" commands={commands} recommended />
              <Account name="Codex" sub="Your ChatGPT plan (optional)" h={app.health.codex} kind="codex" commands={commands} />
              {!ready(app.health.claude) && !ready(app.health.codex) && (
                <p className="hint warn">
                  <TriangleAlert size={13} /> Chief can’t answer until one of these is ready. You can carry on and finish this later in Settings › Models.
                </p>
              )}
              {!ready(app.health.claude) && ready(app.health.codex) && <p className="hint">Chief will run on Codex for now. Connectors that only exist on Claude need Claude Code.</p>}
            </>
          )}

          {STEPS[step] === 'Safety' && (
            <>
              <h1>How careful should agents be?</h1>
              <p>Agents work in their own project folders. Choose how much they may do without you.</p>
              <div className="choices">
                {AUTONOMY.map((a) => (
                  <button key={a.id} className={`choice ${s.autonomy === a.id ? 'on' : ''} ${a.id === 'full' ? 'risky' : ''}`} onClick={() => save({ autonomy: a.id })}>
                    <b>
                      {a.title}
                      {a.id === 'auto' && <em className="rec"> Recommended</em>}
                    </b>
                    <span>{a.body}</span>
                  </button>
                ))}
              </div>
              <h3>Ask me before risky steps</h3>
              <div className="choices two">
                <button className={`choice ${s.approvals === 'risky' ? 'on' : ''}`} onClick={() => save({ approvals: 'risky' })}>
                  <b>
                    Ask me<em className="rec"> Recommended</em>
                  </b>
                  <span>Agents pause before pushing code, sending things out, installing software or deleting files. You answer here or on your phone.</span>
                </button>
                <button className={`choice ${s.approvals === 'off' ? 'on' : ''}`} onClick={() => save({ approvals: 'off' })}>
                  <b>Don’t ask</b>
                  <span>Risky steps are left to the choice above.</span>
                </button>
              </div>
            </>
          )}

          {STEPS[step] === 'Connectors' && (
            <div className="setup-connectors">
              <h1>What may Chief read?</h1>
              <p>These are the apps connected to your Claude and ChatGPT accounts. They’re all off. Turn on what Chief should use; changes always wait for your OK.</p>
              <ConnectorSettings app={app} lookOnOpen />
            </div>
          )}

          {STEPS[step] === 'Extras' && (
            <>
              <h1>Extras</h1>
              <p>All optional. Each one is in Settings too.</p>
              <h3>Daily check-in</h3>
              <p className="hint">Chief looks over everything and tells you what needs you. It only messages you when something does.</p>
              <div className="choices">
                {(
                  [
                    ['off', 'Off'],
                    ['morning', 'Every morning'],
                    ['twice', 'Morning and evening'],
                  ] as const
                ).map(([id, title]) => (
                  <button key={id} className={`choice ${s.checkins.mode === id ? 'on' : ''}`} onClick={() => save({ checkins: { ...s.checkins, mode: id } })}>
                    <b>{title}</b>
                  </button>
                ))}
              </div>
              {s.checkins.mode !== 'off' && (
                <Field label="Morning check-in">
                  <input type="time" value={s.checkins.morning} onChange={(e) => e.target.value && save({ checkins: { ...s.checkins, morning: e.target.value } })} />
                </Field>
              )}
              <h3>Local models</h3>
              <p className="hint">
                {app.health.local.installed
                  ? `LM Studio is here (${app.health.local.detail}). Chief can use it for quick, free jobs.`
                  : 'With LM Studio, Chief can run small jobs on this Mac for free. Install it, download a model, and Chief finds it.'}{' '}
                <a href="https://lmstudio.ai" target="_blank" rel="noreferrer">
                  lmstudio.ai <ExternalLink size={11} />
                </a>
              </p>
            </>
          )}

          {STEPS[step] === 'Your phone' && (
            <>
              <h1>Chief on your phone</h1>
              <p>
                Open Chief from your phone and get its notifications, through Tailscale: a free, private network between your own devices. Skip it if you only use this Mac; it’s in Settings › Phone &
                alerts whenever you want it.
              </p>
              <PhoneChecklist app={app} />
            </>
          )}

          {STEPS[step] === 'Done' && (
            <>
              <h1>You’re set</h1>
              <p>Tell Chief about anything on your plate. Try one of these, or write your own:</p>
              <div className="suggestions">
                {SUGGESTIONS.map((x) => (
                  <button key={x} onClick={() => finish(x)}>
                    {x}
                  </button>
                ))}
              </div>
            </>
          )}
          {err && <p className="hint err">{err}</p>}
        </div>

        <footer className="setup-foot">
          {step > 0 ? (
            <button className="btn ghost" onClick={() => setStep(step - 1)}>
              <ArrowLeft size={14} /> Back
            </button>
          ) : (
            <span />
          )}
          {step < STEPS.length - 1 ? (
            <button className={`btn ${skippable ? 'ghost' : 'primary'}`} onClick={next}>
              {step === 0 ? 'Get started' : skippable ? 'Skip for now' : 'Continue'} <ArrowRight size={14} />
            </button>
          ) : (
            <button className="btn primary" onClick={() => finish()}>
              Open Chief <ArrowRight size={14} />
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}

/** One AI account: where it stands, and the one thing to do next (opens Terminal with the command). */
function Account({
  name,
  sub,
  h,
  kind,
  commands,
  recommended,
}: {
  name: string;
  sub: string;
  h: ProviderHealth;
  kind: 'claude' | 'codex';
  commands: Record<string, { command: string }>;
  recommended?: boolean;
}) {
  const [sent, setSent] = useState<{ command: string; opened: boolean; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const checking = h.detail === 'checking…';
  const ok = h.installed && h.loggedIn;
  const todo = !h.installed ? 'install' : h.outdated ? 'update' : !h.loggedIn ? 'login' : null;
  const label = { install: 'Install', update: 'Update', login: 'Sign in' } as const;
  const status = checking ? 'Checking…' : ok ? `Ready${h.version ? ` · ${h.version}` : ''}` : !h.installed ? 'Not installed' : h.outdated ? 'Needs an update' : 'Not signed in';

  // While something is in progress in Terminal, look again every few seconds.
  useEffect(() => {
    if (!sent || ok) return;
    const t = setInterval(() => void fetch('/api/health?quick=1', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }), 4000);
    return () => clearInterval(t);
  }, [sent, ok]);
  useEffect(() => setSent(null), [todo]);

  const run = async () => {
    if (!todo) return;
    setBusy(true);
    try {
      setSent(await api('POST', '/setup/terminal', { action: `${kind}-${todo}` }));
    } catch (e: any) {
      setSent({ command: '', opened: false, error: e.message });
    }
    setBusy(false);
  };

  return (
    <div className={`account ${ok ? 'ok' : ''}`}>
      <div className="account-head">
        <div>
          <b>
            {name}
            {recommended && <em className="rec"> Recommended</em>}
          </b>
          <span>{sub}</span>
        </div>
        <span className={`account-status ${ok ? 'ok' : checking ? '' : 'todo'}`}>
          {ok && <Check size={13} />} {status}
        </span>
      </div>
      {todo && !checking && (
        <div className="account-do">
          <button className="btn small primary" disabled={busy} onClick={run}>
            <Terminal size={13} /> {label[todo]}
          </button>
          <span className="hint">{todo === 'login' ? 'Opens Terminal, then your browser to sign in.' : 'Opens Terminal and runs the official installer.'} Chief notices when it’s done.</span>
        </div>
      )}
      {todo && !checking && commands[`${kind}-${todo}`] && (
        <p className="hint">
          {sent?.error ? sent.error : sent?.opened ? 'Running in Terminal. Follow the steps there. It runs:' : sent ? 'Run this in Terminal:' : 'It runs:'}
          <code className="account-cmd">{commands[`${kind}-${todo}`].command}</code>
        </p>
      )}
    </div>
  );
}
