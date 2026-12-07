import { useState } from 'react';
import type { AppState, RealProvider, Settings } from '../shared/types';
import { enabledModels, modelState } from '../shared/models';
import { COST, NAME, choices, defaultWords, modelSetting, status, summary, type Role } from '../shared/modelDefaults';

/** Settings › Models › Defaults: what runs Chief, where new agents go, and a sentence saying what
 *  that means. Each choice says what it costs and whether it's ready; the model sits under the one
 *  chosen. The words come from shared/modelDefaults.ts. */
export function ModelDefaults({ app, s, save }: { app: AppState; s: Settings; save: (p: Partial<Settings>) => void }) {
  const said = summary(app, s);
  const worker = s.defaultWorkerProvider as RealProvider;
  // The models other providers use when Chief puts one job there.
  const others = choices(app, s, 'worker').filter((p) => p !== worker && modelSetting(p, 'worker'));
  const [more, setMore] = useState(false);
  return (
    <>
      <h3>Defaults</h3>
      <div className="defaults-block">
        <div className="defaults-title">Chief, your manager</div>
        <p className="hint">Reads your messages, plans the work and starts agents. It sees everything you share with it, so a strong model does this best.</p>
        <ProviderChoice app={app} s={s} save={save} role="pm" />
      </div>
      <div className="defaults-block">
        <div className="defaults-title">Agents, who do the work</div>
        <p className="hint">Where new agents go, unless Chief or you pick another provider for a job.</p>
        <ProviderChoice app={app} s={s} save={save} role="worker" />
        <label className="defaults-line">
          Up to
          <select value={String(s.maxConcurrentAgents)} onChange={(e) => save({ maxConcurrentAgents: Number(e.target.value) })}>
            {[2, 4, 6, 8].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          agents at once; more wait their turn.
        </label>
      </div>
      <div className={`defaults-summary${said.warnings.length ? ' warn' : ''}`} aria-live="polite">
        <p>{said.text}</p>
        {said.warnings.map((w) => (
          <p key={w} className="defaults-warning">
            {w}
          </p>
        ))}
      </div>
      {others.length > 0 && (
        <div className="defaults-more">
          <button className="defaults-more-toggle" aria-expanded={more} onClick={() => setMore(!more)}>
            Model for each provider when Chief puts a job there
            <span className="muted">{more ? 'Hide' : 'Show'}</span>
          </button>
          {more && (
            <div className="grid2">
              {others.map((p) => (
                <label key={p} className="field">
                  <span>{NAME[p]}</span>
                  <ProviderModel app={app} s={s} save={save} p={p} role="worker" />
                </label>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** One radio list of providers, with the chosen one's model under it. */
function ProviderChoice({ app, s, save, role }: { app: AppState; s: Settings; save: (p: Partial<Settings>) => void; role: Role }) {
  const value = (role === 'pm' ? s.pmProvider : s.defaultWorkerProvider) as RealProvider;
  const set = (p: RealProvider) => save(role === 'pm' ? { pmProvider: p as Settings['pmProvider'] } : { defaultWorkerProvider: p as Settings['defaultWorkerProvider'] });
  return (
    <div className="provider-choices" role="radiogroup" aria-label={role === 'pm' ? 'Chief runs on' : 'Agents run on, by default'}>
      {choices(app, s, role).map((p) => {
        const st = status(app, s, p);
        const on = p === value;
        const key = modelSetting(p, role);
        // Local and pay-per-use providers have one model for Chief and agents alike.
        const shared = p === 'local' || p === 'openrouter' || p === 'stav';
        return (
          <div key={p} className={`provider-choice${on ? ' on' : ''}`}>
            <label className="provider-choice-row">
              <input type="radio" name={`runs-on-${role}`} checked={on} onChange={() => set(p)} />
              <span className="provider-choice-name">{NAME[p]}</span>
              <span className="provider-choice-cost">{COST[p]}</span>
              <span className={`provider-choice-status ${st.usable ? 'ok' : 'warn'}`}>{st.text}</span>
            </label>
            {on && key && (
              <label className="provider-choice-model">
                <span>Model</span>
                <ProviderModel app={app} s={s} save={save} p={p} role={role} />
                {shared && <span className="muted">The same for Chief and agents on {NAME[p]}.</span>}
              </label>
            )}
          </div>
        );
      })}
    </div>
  );
}

function ProviderModel({ app, s, save, p, role }: { app: AppState; s: Settings; save: (p: Partial<Settings>) => void; p: RealProvider; role: Role }) {
  const key = modelSetting(p, role)!;
  return <ModelSelect app={app} prefs={s.models} provider={p} value={String(s[key] ?? '')} empty={defaultWords(app, s, p)} onChange={(v) => save({ [key]: v })} />;
}

/** A model choice: the models switched on for that provider, plus the default. */
export function ModelSelect({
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
