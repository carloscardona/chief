import { useState } from 'react';
import { Plus, RefreshCw, Search, X } from 'lucide-react';
import type { AppState, RealProvider, Settings } from '../shared/types';
import { ALL_PROVIDERS, PROVIDER_LABEL, catalog, isOn } from '../shared/models';
import { isAcpId } from '../shared/acp';
import { HOSTED, HOSTED_IDS, isHostedId } from '../shared/hosted';
import { api } from './store';

type Prefs = Settings['models'];
const TABS: RealProvider[] = ALL_PROVIDERS;

/** Settings › Models: every model each provider offers, with a switch. Only models switched on are
 *  offered as defaults and to Chief. Changes go into the section's draft, like the rest of it. */
export function ModelPicker({ app, prefs, onChange }: { app: AppState; prefs: Prefs; onChange: (p: Prefs) => void }) {
  const [tab, setTab] = useState<RealProvider>('claude');
  const [filter, setFilter] = useState('');
  const [newId, setNewId] = useState('');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [tests, setTests] = useState<Record<string, { ok: boolean; message: string } | 'running'>>({});

  const all = catalog(tab, prefs, app.health);
  const q = filter.trim().toLowerCase();
  const shown = q ? all.filter((m) => `${m.label} ${m.id} ${m.note ?? ''}`.toLowerCase().includes(q)) : all;
  const onCount = all.filter((m) => isOn(tab, m, prefs)).length;

  const setP = (patch: Partial<Prefs[RealProvider]>) => onChange({ ...prefs, [tab]: { ...prefs[tab], ...patch } });
  const toggle = (id: string, v: boolean) => setP({ on: { ...prefs[tab].on, [id]: v } });
  const setAll = (v: boolean) => setP({ on: { ...prefs[tab].on, ...Object.fromEntries(shown.map((m) => [m.id, v])) } });
  const add = () => {
    const id = newId.trim();
    if (!id || /\s/.test(id)) return setNote('A model id has no spaces, e.g. claude-opus-5-5.');
    if (all.some((m) => m.id === id)) return setNote(`${id} is already in the list.`);
    setP({ added: [...prefs[tab].added, id], on: { ...prefs[tab].on, [id]: true } });
    setNewId('');
    setNote(`Added ${id}.`);
  };
  const remove = (id: string) => {
    const on = { ...prefs[tab].on };
    delete on[id];
    setP({ added: prefs[tab].added.filter((x) => x !== id), on });
  };
  const test = async (id: string) => {
    const key = `${tab}:${id}`;
    setTests((t) => ({ ...t, [key]: 'running' }));
    try {
      const r = await api('POST', '/models/test', { provider: tab, id });
      setTests((t) => ({ ...t, [key]: r }));
    } catch (e: any) {
      setTests((t) => ({ ...t, [key]: { ok: false, message: e.message } }));
    }
  };
  const refresh = async () => {
    setBusy('refresh');
    setNote('');
    try {
      const r = await api('POST', '/models/refresh', {});
      const more = HOSTED_IDS.filter((id) => r[id]).map((id) => `${r[id]} on ${HOSTED[id].name}`);
      setNote(`Found ${r.codex} Codex and ${r.local} local models${more.length ? `, and ${more.join(' and ')}` : ''}.`);
    } catch (e: any) {
      setNote(e.message);
    } finally {
      setBusy('');
    }
  };

  const empty =
    tab === 'codex'
      ? app.health.codex.installed
        ? 'Codex didn’t list its models. Press Refresh models to try again.'
        : 'Codex isn’t installed.'
      : tab === 'local'
        ? 'LM Studio has no chat models, or isn’t reachable. Download one in LM Studio, then Refresh models.'
        : isAcpId(tab)
          ? app.health[tab]?.installed
            ? `${PROVIDER_LABEL[tab]} didn’t list its models. Press Refresh models to try again.`
            : `${PROVIDER_LABEL[tab]} isn’t set up. Set it up in AI accounts.`
          : isHostedId(tab)
            ? app[tab]
              ? `${HOSTED[tab].name}’s model list hasn’t loaded. Press Refresh models.`
              : `${HOSTED[tab].name} isn’t set up. Add its key under ${HOSTED[tab].name} above.`
            : 'No models.';

  return (
    <div className="model-picker">
      <div className="mp-head">
        <div className="mp-tabs">
          {TABS.map((p) => (
            <button key={p} className={p === tab ? 'on' : ''} onClick={() => (setTab(p), setFilter(''), setNote(''))}>
              {PROVIDER_LABEL[p]}
              <small>{catalog(p, prefs, app.health).filter((m) => isOn(p, m, prefs)).length}</small>
            </button>
          ))}
        </div>
        <button className="btn ghost small" disabled={busy === 'refresh'} onClick={refresh} title="Load the Codex, LM Studio, OpenRouter and Stav model lists again">
          <RefreshCw size={12} className={busy === 'refresh' ? 'rot' : ''} /> Refresh models
        </button>
      </div>

      <div className="mp-bar">
        <label className="mp-filter">
          <Search size={13} />
          <input placeholder={`Filter ${PROVIDER_LABEL[tab]} models…`} value={filter} onChange={(e) => setFilter(e.target.value)} />
        </label>
        <span className="muted mp-count">
          {onCount} of {all.length} on
        </span>
        {/* Many hosted models, each costing credit: switching them all on takes a filter first. */}
        {shown.length > 0 && (!isHostedId(tab) || !!q) && (
          <button className="btn ghost small" onClick={() => setAll(!shown.every((m) => isOn(tab, m, prefs)))}>
            {shown.every((m) => isOn(tab, m, prefs)) ? 'All off' : 'All on'}
          </button>
        )}
      </div>

      <div className="mp-list">
        {all.length === 0 && <p className="hint">{empty}</p>}
        {all.length > 0 && shown.length === 0 && <p className="hint">No model matches “{filter}”.</p>}
        {shown.map((m) => {
          const on = isOn(tab, m, prefs);
          const t = tests[`${tab}:${m.id}`];
          return (
            <div key={m.id} className={`mp-row ${on ? '' : 'off'}`}>
              <div className="grow">
                <div className="mp-name">
                  <span>{m.label}</span>
                  {m.label !== m.id && <code>{m.id}</code>}
                  {m.added && <small className="tag">added</small>}
                </div>
                {m.note && <small className="muted mp-note">{m.note}</small>}
                {t && <small className={`mp-test ${t === 'running' ? '' : t.ok ? 'ok' : 'bad'}`}>{t === 'running' ? 'Testing…' : t.ok ? `Works: “${t.message}”` : `Didn’t work: ${t.message}`}</small>}
              </div>
              {tab !== 'local' && !isAcpId(tab) && (
                <button
                  className="btn ghost small"
                  disabled={t === 'running' || (isHostedId(tab) && !app[tab])}
                  onClick={() => test(m.id)}
                  title="Send it one tiny request (uses a little of your subscription)"
                >
                  Test
                </button>
              )}
              {m.added && (
                <button className="icon-btn ghost" title="Remove from the list" onClick={() => remove(m.id)}>
                  <X size={13} />
                </button>
              )}
              <button role="switch" aria-checked={on} aria-label={`${m.label} ${on ? 'on' : 'off'}`} className={`toggle ${on ? 'on' : ''}`} onClick={() => toggle(m.id, !on)}>
                <i />
              </button>
            </div>
          );
        })}
      </div>

      {/* Paid models come only from the provider's list, which is where their prices come from. */}
      {(tab === 'claude' || tab === 'codex') && (
        <div className="mp-add">
          <input
            placeholder={tab === 'claude' ? 'Add a model id, e.g. claude-opus-5-5' : 'Add a model id'}
            value={newId}
            spellCheck={false}
            onChange={(e) => setNewId(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && add()}
          />
          <button className="btn ghost small" disabled={!newId.trim()} onClick={add}>
            <Plus size={12} /> Add
          </button>
        </div>
      )}
      {note && <p className="hint">{note}</p>}
      {tab === 'claude' && <p className="hint">Claude Code can’t list its models, so Chief keeps this list. Short names like opus and sonnet always mean the newest version.</p>}
      {tab === 'opencode' && all.length > 0 && (
        <p className="hint">
          OpenCode’s free models, for agents. Each one says what its provider does with what you send: only the ones that keep nothing are on until you switch others on. They’re free for a limited
          time, so the list changes.
        </p>
      )}
      {isHostedId(tab) && app[tab] && (
        <p className="hint">
          Every {HOSTED[tab].name} model that can use tools{tab === 'stav' ? ' and that your workspace allows' : ''}, with its price. Switch on only the few you want Chief to use; each request spends
          your credit. Test sends one tiny request (a fraction of a cent on most models). Only models from this list can be used: their prices are what keep Chief within your cost limits.
        </p>
      )}
    </div>
  );
}
