import { useEffect, useState } from 'react';
import type { AppState, RealProvider, Settings } from '../shared/types';
import { api } from './store';
import { Field, Seg } from './bits';
import { ModelPicker } from './ModelPicker';
import { HOSTED_MODEL_SETTING, enabledModels, modelState } from '../shared/models';
import { HOSTED, HOSTED_IDS, isHostedId } from '../shared/hosted';

const PROVIDERS: [string, string][] = [
  ['claude', 'Claude'],
  ['codex', 'Codex'],
  ['local', 'Local'],
];

/** Settings › Models: which models Chief may use and runs on, and the limits on each agent's turn.
 *  How each one has done is on the Track record page. */
export function ModelSettings({ app, s, save }: { app: AppState; s: Settings; save: (p: Partial<Settings>) => void }) {
  // Same rule as the server: the loaded model, else the one used last, else the first; only models switched on.
  const lh = app.health.local;
  const localOn = (id: string) => modelState('local', id, s.models, app.health) !== 'off';
  const lm = (lh.models ?? []).filter(localOn);
  const autoLocal = (lh.loaded ?? []).filter(localOn)[0] || (s.lastLocalModel && lm.includes(s.lastLocalModel) ? s.lastLocalModel : '') || lm[0] || '';
  // Defaults that go back to the default because their model is switched off.
  const offNow = (p: RealProvider, id: string) => !!id && modelState(p, id, s.models, app.health) === 'off';
  const resets = [
    (s.pmProvider === 'claude' || s.pmProvider === 'codex') && offNow(s.pmProvider, s.pmModel) && 'Chief’s model',
    offNow('claude', s.claudeWorkerModel) && 'the Claude agent model',
    offNow('codex', s.codexWorkerModel) && 'the Codex agent model',
    offNow('local', s.localModel) && 'the local model',
    ...HOSTED_IDS.map((id) => offNow(id, s[HOSTED_MODEL_SETTING[id]]) && `the ${HOSTED[id].name} model`),
    offNow('opencode', s.opencodeModel) && 'the OpenCode model',
  ].filter(Boolean) as string[];
  // A hosted provider is offered once set up (or while something still points at it).
  const uses = (p: string) => s.pmProvider === p || s.defaultWorkerProvider === p;
  const shown = HOSTED_IDS.filter((id) => app[id] || uses(id) || s[HOSTED_MODEL_SETTING[id]]);
  const providers: [string, string][] = [...PROVIDERS, ...shown.filter((id) => app[id] || uses(id)).map((id) => [id, HOSTED[id].name] as [string, string])];
  // OpenCode's free models run agents only, once it's set up.
  const opencode = !!app.health.opencode?.installed || s.defaultWorkerProvider === 'opencode';
  const agentProviders: [string, string][] = opencode ? [...providers, ['opencode', 'OpenCode']] : providers;
  const ready = (k: RealProvider) => !!app.health[k]?.installed && !!app.health[k]?.loggedIn;

  return (
    <>
      <h3>Models</h3>
      <p className="hint">Switch on the models Chief may use. Only these are offered below and when Chief picks a model for an agent. How each has done is on the Track record page.</p>
      <ModelPicker app={app} prefs={s.models} onChange={(models) => save({ models })} />
      {resets.length > 0 && <p className="hint warn">{resets.join(', ')} goes back to the default, because that model is switched off.</p>}

      <h3>Defaults</h3>
      <div className="grid2">
        <Field label="Chief runs on">
          <Seg value={s.pmProvider} onChange={(v) => save({ pmProvider: v as any })} options={providers} />
        </Field>
        <Field label="Agents run on, by default">
          <Seg value={s.defaultWorkerProvider} onChange={(v) => save({ defaultWorkerProvider: v as any })} options={agentProviders} />
        </Field>
        <Field label="Chief’s model">
          {s.pmProvider === 'local' || isHostedId(s.pmProvider) ? (
            <select disabled value="">
              <option value="">Uses the {isHostedId(s.pmProvider) ? HOSTED[s.pmProvider].name : 'local'} model below</option>
            </select>
          ) : (
            <ModelSelect app={app} prefs={s.models} provider={s.pmProvider as RealProvider} value={s.pmModel} empty="CLI default" onChange={(v) => save({ pmModel: v })} />
          )}
        </Field>
        <Field label="Claude agent model">
          <ModelSelect app={app} prefs={s.models} provider="claude" value={s.claudeWorkerModel} empty="CLI default" onChange={(v) => save({ claudeWorkerModel: v })} />
        </Field>
        <Field label="Codex agent model">
          <ModelSelect app={app} prefs={s.models} provider="codex" value={s.codexWorkerModel} empty="CLI default" onChange={(v) => save({ codexWorkerModel: v })} />
        </Field>
        <Field label="Local model">
          <ModelSelect app={app} prefs={s.models} provider="local" value={s.localModel} empty={autoLocal ? `Auto (${autoLocal})` : 'No models found'} onChange={(v) => save({ localModel: v })} />
        </Field>
        {shown.map((id) => {
          const on = enabledModels(id, s.models, app.health);
          const key = HOSTED_MODEL_SETTING[id];
          return (
            <Field key={id} label={`${HOSTED[id].name} model`}>
              <ModelSelect app={app} prefs={s.models} provider={id} value={s[key]} empty={on[0] ? `Auto (${on[0].label})` : 'Switch some on above'} onChange={(v) => save({ [key]: v })} />
            </Field>
          );
        })}
        {opencode && (
          <Field label="OpenCode model">
            <ModelSelect
              app={app}
              prefs={s.models}
              provider="opencode"
              value={s.opencodeModel}
              empty={enabledModels('opencode', s.models, app.health)[0] ? `Auto (${enabledModels('opencode', s.models, app.health)[0].label})` : 'Switch some on above'}
              onChange={(v) => save({ opencodeModel: v })}
            />
          </Field>
        )}
        <Field label="Agents working at once">
          <Seg
            value={String(s.maxConcurrentAgents)}
            onChange={(v) => save({ maxConcurrentAgents: Number(v) })}
            options={[
              ['2', '2'],
              ['4', '4'],
              ['6', '6'],
              ['8', '8'],
            ]}
          />
        </Field>
      </div>

      <div className="agent-limits">
        <h4>Limits per agent turn</h4>
        <p className="hint">
          An agent that reaches one is stopped and Chief is told, so a stuck agent can’t run on. Each message to an agent starts a fresh allowance. Time spent waiting for your OK doesn’t count. Cost
          applies to Claude agents and OpenRouter and Stav ones (priced at their rates); Codex, local and OpenCode agents have no cost per turn. 0 means no limit.
        </p>
        <div className="grid3">
          <Field label="Minutes">
            <input type="number" min={0} max={1440} value={s.agentLimits.minutes} onChange={(e) => save({ agentLimits: { ...s.agentLimits, minutes: Number(e.target.value) } })} />
          </Field>
          <Field label="Tool calls">
            <input type="number" min={0} max={5000} value={s.agentLimits.toolCalls} onChange={(e) => save({ agentLimits: { ...s.agentLimits, toolCalls: Number(e.target.value) } })} />
          </Field>
          <Field label="Cost (US$)">
            <input type="number" min={0} max={1000} step={0.5} value={s.agentLimits.costUsd} onChange={(e) => save({ agentLimits: { ...s.agentLimits, costUsd: Number(e.target.value) } })} />
          </Field>
        </div>
        <label className="n8n-switch resume-switch">
          <input type="checkbox" checked={s.resumeAfterRestart} onChange={(e) => save({ resumeAfterRestart: e.target.checked })} />
          <span>
            <b>Resume agents after a restart.</b> If Chief restarts (the Mac reboots, an update) while agents are working, they carry on by themselves, once each, if they were active in the last 6
            hours. They’re told what was already done, and steps that need your OK still ask.
          </span>
        </label>
      </div>

      {/* Only for models that use it: shown once local models or a hosted provider are ready. */}
      {(ready('local') || HOSTED_IDS.some(ready)) && <LocalSearch app={app} value={s.localSearch} onChange={(v) => save({ localSearch: v })} />}
      {ready('local') && (
        <p className="hint local-hint">
          When a local agent starts, Chief starts LM Studio’s server if it’s off and loads the model with a 32k context window if it isn’t already (Chief’s instructions and tools alone take about 4k).
          Only one local agent runs at a time; others wait in the queue. Local agents read web pages with Chief’s own tools, and search through the choice above.
        </p>
      )}
    </>
  );
}

/** Web search for local agents: DuckDuckGo, Brave (with a key saved right away) or off. */
function LocalSearch({ app, value, onChange }: { app: AppState; value: Settings['localSearch']; onChange: (v: Settings['localSearch']) => void }) {
  const [key, setKey] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (path: string, body: object, done: (r: any) => string) => {
    setBusy(true);
    setNote('');
    try {
      setNote(done(await api('POST', path, body)));
    } catch (e: any) {
      setNote(e.message);
    } finally {
      setBusy(false);
    }
  };
  const saved = app.settings.localSearch ?? 'duckduckgo';
  // A test result is about the choice it ran with.
  useEffect(() => setNote(''), [value]);
  return (
    <div className="local-search">
      <Field label="Web search for local, OpenRouter and Stav agents">
        <Seg
          value={value ?? 'duckduckgo'}
          onChange={(v) => onChange(v as Settings['localSearch'])}
          options={[
            ['duckduckgo', 'DuckDuckGo'],
            ['brave', 'Brave'],
            ['off', 'Off'],
          ]}
        />
      </Field>
      <p className="hint">
        Local, OpenRouter and Stav models can’t use Claude’s web search, so Chief searches for them and they read the pages with fetch_url. Searches go to {value === 'brave' ? 'Brave' : 'DuckDuckGo'},
        not just this Mac.
        {value === 'brave'
          ? ' Brave is the reliable choice; it needs a free API key from brave.com/search/api.'
          : value === 'duckduckgo'
            ? ' DuckDuckGo is best-effort: it isn’t made for programs and may refuse searches for a while after a burst (Chief then pauses searching for 15 minutes). For dependable search, use Brave with a free key.'
            : ''}
      </p>
      {value === 'brave' && (
        <div className="local-search-key">
          <input
            type="password"
            placeholder={app.search?.braveKey ? `Brave API key (${app.search.braveKey}; leave empty to keep)` : 'Brave Search API key'}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <button className="btn small" disabled={busy || !key.trim()} onClick={() => run('/search/key', { key }, () => 'Key saved.').then(() => setKey(''))}>
            Save key
          </button>
          {app.search?.braveKey && (
            <button className="btn ghost small" disabled={busy} onClick={() => run('/search/key', { off: true }, () => 'Key removed.')}>
              Remove key
            </button>
          )}
        </div>
      )}
      {value !== 'off' && (
        <div className="local-search-test">
          <button
            className="btn ghost small"
            disabled={busy || value !== saved}
            title={value !== saved ? 'Saving the choice first…' : 'Run one search'}
            onClick={() =>
              run('/search/test', {}, (r) =>
                r.results.length ? `Search works. A test search for “${r.query}” found: ${r.results.map((x: any) => x.title).join(' · ')}` : `A test search for “${r.query}” found nothing.`,
              )
            }
          >
            Test search
          </button>
          {value !== saved && <span className="muted">Saving…</span>}
        </div>
      )}
      {note && <p className="hint">{note}</p>}
    </div>
  );
}

/** A default-model choice: the models switched on for that provider, plus the default. */
function ModelSelect({
  app,
  prefs,
  provider,
  value,
  empty,
  onChange,
}: {
  app: AppState;
  prefs: Settings['models'];
  provider: RealProvider;
  value: string;
  empty: string;
  onChange: (v: string) => void;
}) {
  const on = enabledModels(provider, prefs, app.health);
  const st = value ? modelState(provider, value, prefs, app.health) : 'on';
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{empty}</option>
      {on.map((m) => (
        <option key={m.id} value={m.id}>
          {m.label !== m.id ? `${m.label} (${m.id})` : m.id}
        </option>
      ))}
      {value && st !== 'on' && (
        <option value={value}>
          {value} {st === 'off' ? '(switched off)' : '(not in the list)'}
        </option>
      )}
    </select>
  );
}
