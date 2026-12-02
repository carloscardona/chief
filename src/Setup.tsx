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
import { KIND_TAG, SETUP_STEPS, primaryLabel, setupSummary } from '../shared/setupSteps';

/** First-run setup: the AI accounts Chief works with, how careful it is, connectors and extras.
 *  Every choice is saved the moment it's made and is also in Settings; "Run setup again" there
 *  brings this back. The main button always says what pressing it does. */
export function Setup({ app }: { app: AppState }) {
  const [step, setStep] = useState(0);
  const [seen, setSeen] = useState(0);
  const [commands, setCommands] = useState<Record<string, { command: string }>>({});
  useEffect(() => {
    fetch('/api/setup/actions')
      .then((r) => r.json())
      .then(setCommands)
      .catch(() => {});
  }, []);
  const [err, setErr] = useState('');
  const [savedAt, setSavedAt] = useState(0);
  const s = app.settings;
  const cur = SETUP_STEPS[step];
  const save = async (body: Partial<Settings>) => {
    setErr('');
    try {
      await api('POST', '/settings', body);
      setSavedAt(Date.now());
    } catch (e: any) {
      setErr(e.message);
    }
  };
  // "Saved" shows for a moment after each choice.
  useEffect(() => {
    if (!savedAt) return;
    const t = setTimeout(() => setSavedAt(0), 2500);
    return () => clearTimeout(t);
  }, [savedAt]);
  const finish = async (task?: string) => {
    await api('POST', '/setup/done', { done: true });
    if (task) await api('POST', '/chat', { text: task });
  };
  const ready = (h: ProviderHealth) => h.installed && h.loggedIn;
  const accountReady = ready(app.health.claude) || ready(app.health.codex);
  const go = (i: number) => {
    setErr('');
    setSavedAt(0);
    setStep(i);
    setSeen((n) => Math.max(n, i));
  };
  const next = async () => {
    // Only Codex is ready: Chief and its agents run there until Claude is set up.
    if (cur.id === 'accounts' && !ready(app.health.claude) && ready(app.health.codex) && s.pmProvider === 'claude') await save({ pmProvider: 'codex', defaultWorkerProvider: 'codex' });
    if (cur.id === 'done') return finish();
    go(step + 1);
  };
  const useRecommended = () => {
    if (!accountReady && !confirm('No AI account is set up yet, so Chief can’t answer until you add one in Settings › AI accounts. Open Chief anyway?')) return;
    void finish();
  };
  const summary = setupSummary({
    settings: s,
    health: app.health,
    connectors: (app.connectorCatalog ?? []).map((c) => ({ name: c.name, mode: c.mode })),
    phoneOn: !!app.remote?.serving,
  });

  return (
    <div className="setup">
      <div className="setup-card">
        <header className="setup-head">
          <Logo size={28} />
          <nav className="setup-steps" aria-label={`Step ${step + 1} of ${SETUP_STEPS.length}`}>
            {SETUP_STEPS.map((x, i) => (
              <button
                key={x.id}
                className={`${i < step ? 'done' : i === step ? 'on' : ''} ${x.kind === 'required' ? 'req' : ''}`}
                disabled={i > seen}
                onClick={() => go(i)}
                title={x.kind === 'required' ? `${x.label} (required)` : x.label}
              >
                <i />
                <span>{x.label}</span>
              </button>
            ))}
          </nav>
          <button className="btn ghost small" onClick={useRecommended} title="Keep the recommended settings and open Chief. You can run setup again from Settings.">
            Use recommended settings
          </button>
        </header>

        <div className="setup-body">
          {KIND_TAG[cur.kind] && (
            <div className="setup-tagline">
              <span className={`setup-tag ${cur.kind}`}>{KIND_TAG[cur.kind]}</span>
              {savedAt > 0 && (
                <span className="setup-saved">
                  <Check size={12} /> Saved
                </span>
              )}
            </div>
          )}

          {cur.id === 'welcome' && (
            <>
              <h1>Welcome to Chief</h1>
              <p>
                Chief is your project manager. You tell it what you’re working on, and it plans the work, puts AI agents on it and keeps you posted. It runs on this Mac, using your own Claude and
                ChatGPT subscriptions.
              </p>
              <p>
                Only one thing is required: an AI account. Everything else already has a recommended setting, and each choice is saved the moment you make it. At the end you’ll see a summary, and
                everything can be changed later in Settings.
              </p>
            </>
          )}

          {cur.id === 'accounts' && (
            <>
              <h1>Your AI accounts</h1>
              <p>Chief’s agents run on Claude Code and Codex, using your own subscriptions. You need at least one; Claude is recommended.</p>
              <Account name="Claude Code" sub="Your Claude Pro or Max plan" h={app.health.claude} kind="claude" commands={commands} recommended />
              <Account name="Codex" sub="Your ChatGPT plan (optional)" h={app.health.codex} kind="codex" commands={commands} />
              {!accountReady && (
                <p className="hint warn">
                  <TriangleAlert size={13} /> Chief can’t answer until one of these is ready. You can carry on and finish this later in Settings › AI accounts.
                </p>
              )}
              {!ready(app.health.claude) && ready(app.health.codex) && <p className="hint">Chief will run on Codex for now. Connectors that only exist on Claude need Claude Code.</p>}
            </>
          )}

          {cur.id === 'safety' && (
            <>
              <h1>How careful should agents be?</h1>
              <p>Agents work in their own project folders. The recommended choices are already set; pick another if you like.</p>
              <div className="choices">
                {AUTONOMY.map((a) => (
                  <button key={a.id} className={`choice ${s.autonomy === a.id ? 'on' : ''} ${a.id === 'full' ? 'risky' : ''}`} onClick={() => save({ autonomy: a.id })}>
                    <b>
                      {a.title}
                      {a.id === 'auto' && <em className="rec"> Recommended</em>}
                      {s.autonomy === a.id && <em className="cur"> Current</em>}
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
                    {s.approvals === 'risky' && <em className="cur"> Current</em>}
                  </b>
                  <span>Agents pause before pushing code, sending things out, installing software or deleting files. You answer here or on your phone.</span>
                </button>
                <button className={`choice ${s.approvals === 'off' ? 'on' : ''}`} onClick={() => save({ approvals: 'off' })}>
                  <b>Don’t ask{s.approvals === 'off' && <em className="cur"> Current</em>}</b>
                  <span>Risky steps are left to the choice above.</span>
                </button>
              </div>
            </>
          )}

          {cur.id === 'connectors' && (
            <div className="setup-connectors">
              <h1>What may Chief read?</h1>
              <p>The apps connected to your Claude and ChatGPT accounts. They all start off, and Continue leaves them off. Turn on what Chief should use; changes always wait for your OK.</p>
              <ConnectorSettings app={app} lookOnOpen />
            </div>
          )}

          {cur.id === 'extras' && (
            <>
              <h1>Extras</h1>
              <p>Already set to the recommended choices. Change them here if you like.</p>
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
                    <b>
                      {title}
                      {s.checkins.mode === id && <em className="cur"> Current</em>}
                    </b>
                  </button>
                ))}
              </div>
              {s.checkins.mode !== 'off' && (
                <Field label="Morning check-in">
                  <input type="time" value={s.checkins.morning} onChange={(e) => e.target.value && save({ checkins: { ...s.checkins, morning: e.target.value } })} />
                </Field>
              )}
              {s.checkins.mode === 'twice' && (
                <Field label="Evening check-in">
                  <input type="time" value={s.checkins.evening} onChange={(e) => e.target.value && save({ checkins: { ...s.checkins, evening: e.target.value } })} />
                </Field>
              )}
              <h3>Local models</h3>
              <p className="hint">
                {app.health.local.installed
                  ? `LM Studio is here (${app.health.local.detail}). Chief can use it for quick, free jobs.`
                  : 'Nothing to choose here: with LM Studio, Chief can run small jobs on this Mac for free. Install it, download a model, and Chief finds it.'}{' '}
                <a href="https://lmstudio.ai" target="_blank" rel="noreferrer">
                  lmstudio.ai <ExternalLink size={11} />
                </a>
              </p>
            </>
          )}

          {cur.id === 'phone' && (
            <>
              <h1>Chief on your phone</h1>
              <p>
                Open Chief from your phone and get its notifications, through Tailscale: a free, private network between your own devices. It takes a few installs, so you can also set it up later.
              </p>
              <PhoneChecklist app={app} />
            </>
          )}

          {cur.id === 'done' && (
            <>
              <h1>Here’s how Chief is set up</h1>
              <ul className="setup-summary">
                {summary.map((x) => (
                  <li key={x.label}>
                    <span className="muted">{x.label}</span>
                    <b>{x.value}</b>
                    <button className="btn ghost small" onClick={() => go(SETUP_STEPS.findIndex((st) => st.id === x.step))}>
                      Change
                    </button>
                  </li>
                ))}
              </ul>
              <p>Tell Chief about anything on your plate. Try one of these, or open Chief and write your own:</p>
              <div className="suggestions">
                {SUGGESTIONS.map((x) => (
                  <button key={x} onClick={() => finish(x)}>
                    {x}
                  </button>
                ))}
              </div>
            </>
          )}
          {cur.where && <p className="hint setup-where">Saved as you choose. Change it any time in {cur.where}.</p>}
          {err && <p className="hint err">{err}</p>}
        </div>

        <footer className="setup-foot">
          {step > 0 ? (
            <button className="btn ghost" onClick={() => go(step - 1)}>
              <ArrowLeft size={14} /> Back
            </button>
          ) : (
            <span />
          )}
          <button className={`btn ${cur.id === 'accounts' && !accountReady ? 'ghost' : 'primary'}`} onClick={next}>
            {primaryLabel(cur.id, { accountReady, phoneOn: !!app.remote?.serving })} <ArrowRight size={14} />
          </button>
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
