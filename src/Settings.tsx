import { useEffect, useState } from 'react';
import { Bell, Bot, Brain, Cpu, Mail, Plug, RefreshCw, ShieldCheck, Trash2, Workflow, X } from 'lucide-react';
import type { AppState, RealProvider, Settings } from '../shared/types';
import { api } from './store';
import { PhoneSettings } from './PhoneSettings';
import { BotSettings } from './BotSettings';
import { N8nSettings } from './N8nSettings';
import { ApprovalHistory } from './Approvals';
import { ConnectorSettings } from './Connectors';
import { ModelPicker } from './ModelPicker';
import { ALL_PROVIDERS, PROVIDER_LABEL, enabledModels, modelState, catalog, isOn } from '../shared/models';
import { OPENROUTER } from '../shared/openrouter';
import { scorecard, WINDOW_DAYS } from '../shared/scorecard';

const PROVIDERS: [string, string][] = [
  ['claude', 'Claude'],
  ['codex', 'Codex'],
  ['local', 'Local'],
];

const NOTIFY: { id: Settings['notifications']; title: string; body: string }[] = [
  { id: 'scheduled', title: 'Scheduled', body: 'Reminders, and what Chief reports after a scheduled run or follow-up.' },
  { id: 'all', title: 'Everything', body: 'Also whenever Chief reports on agents that finished.' },
  { id: 'off', title: 'Off', body: 'Only in this window.' },
];

const FALLBACK: { id: Settings['fallback']; title: string; body: string }[] = [
  { id: 'cloud', title: 'Switch to the other one', body: 'Work moves between Claude and Codex until the limit resets. Agents with email or calendar access wait for Claude.' },
  { id: 'any', title: 'Also use the local model', body: 'Same, and if both are out, work moves to the local model (slower, and weaker on hard tasks).' },
  { id: 'off', title: 'Wait for the reset', body: 'Agents pause and carry on by themselves when the limit resets.' },
];

const fmtTime = (t: number) => {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(':00', '').replace(' ', '').toLowerCase();
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
};

export const AUTONOMY: { id: Settings['autonomy']; title: string; body: string }[] = [
  { id: 'edits', title: 'Careful', body: 'Agents can read and edit files in their workspace. Shell commands and anything else that needs approval is refused.' },
  { id: 'auto', title: 'Balanced', body: 'Claude agents use Claude Code’s auto mode, which judges each action; Codex agents are sandboxed to their workspace.' },
  { id: 'full', title: 'Unrestricted', body: 'All permission checks and sandboxes are off. Agents can run anything your user account can.' },
];

type Section = 'models' | 'safety' | 'email' | 'phone' | 'bots' | 'n8n' | 'memory';
const SECTIONS: { id: Section; title: string; icon: typeof Cpu }[] = [
  { id: 'models', title: 'Models', icon: Cpu },
  { id: 'safety', title: 'Safety', icon: ShieldCheck },
  { id: 'email', title: 'Connectors', icon: Plug },
  { id: 'phone', title: 'Phone & alerts', icon: Bell },
  { id: 'bots', title: 'Bots', icon: Bot },
  { id: 'n8n', title: 'n8n', icon: Workflow },
  { id: 'memory', title: 'Memory', icon: Brain },
];

/** How each setting reads in the list of unsaved changes. */
const LABEL: Partial<Record<keyof Settings, string>> = {
  pmProvider: 'Chief runs on',
  defaultWorkerProvider: 'Agents run on',
  pmModel: 'Chief’s model',
  claudeWorkerModel: 'Claude agent model',
  codexWorkerModel: 'Codex agent model',
  localModel: 'Local model',
  localBaseUrl: 'LM Studio server',
  localSearch: 'Web search for local agents',
  resumeAfterRestart: 'Resume agents after a restart',
  maxConcurrentAgents: 'Agents working at once',
  fallback: 'When a subscription runs out',
  autonomy: 'How much agents may do',
  approvals: 'Ask before risky steps',
  approvalTimeoutMin: 'Skip unanswered steps after',
  uploadLimitMb: 'Largest file you can attach',
  uploadsKeepDays: 'Keep uploads for',
  notifications: 'Desktop notifications',
  checkins: 'Check-ins',
  phoneNotifications: 'Phone notifications',
};
const SECTION_OF: Partial<Record<keyof Settings, Section>> = {
  pmProvider: 'models',
  defaultWorkerProvider: 'models',
  pmModel: 'models',
  claudeWorkerModel: 'models',
  codexWorkerModel: 'models',
  localModel: 'models',
  localBaseUrl: 'models',
  localSearch: 'models',
  maxConcurrentAgents: 'models',
  fallback: 'models',
  autonomy: 'safety',
  approvals: 'safety',
  approvalTimeoutMin: 'safety',
  uploadLimitMb: 'safety',
  uploadsKeepDays: 'safety',
  connectors: 'email',
  notifications: 'phone',
  phoneNotifications: 'phone',
  checkins: 'phone',
};
function show(k: keyof Settings, v: unknown): string {
  if (v === '' || v == null) return k === 'localModel' ? 'Auto' : 'CLI default';
  if (typeof v === 'boolean') return v ? 'On' : 'Off';
  const named: Record<string, string> = {
    claude: 'Claude',
    codex: 'Codex',
    local: 'Local',
    duckduckgo: 'DuckDuckGo',
    brave: 'Brave',
    cloud: 'Switch to the other one',
    any: 'Also use the local model',
    off: 'Off',
    edits: 'Careful',
    auto: 'Balanced',
    full: 'Unrestricted',
    risky: 'Ask me',
    all: 'Everything',
    scheduled: 'Scheduled',
  };
  if (k === 'fallback' && v === 'off') return 'Wait for the reset';
  if (k === 'approvals' && v === 'off') return 'Don’t ask';
  if (k === 'uploadLimitMb') return `${v} MB`;
  if (k === 'uploadsKeepDays') return Number(v) ? `${v} days` : 'Forever';
  if (k === 'approvalTimeoutMin') return Number(v) >= 60 ? `${Number(v) / 60} hour${Number(v) > 60 ? 's' : ''}` : `${v} min`;
  return named[String(v)] ?? String(v);
}

export function SettingsModal({ app, onClose }: { app: AppState; onClose: () => void }) {
  // Opened on the phone (through the Tailscale address): what matters there comes first.
  const onPhone = !!app.remote.host && location.hostname === app.remote.host;
  const [section, setSection] = useState<Section>(onPhone ? 'phone' : 'models');
  const [checking, setChecking] = useState(false);
  // Changes wait here until Save, so you see exactly what you're saving.
  const [draft, setDraft] = useState<Partial<Settings>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState('');
  const s: Settings = {
    ...app.settings,
    ...draft,
    connectors: { ...app.settings.connectors, ...(draft.connectors ?? {}) },
    checkins: { ...app.settings.checkins, ...(draft.checkins ?? {}) },
    paused: { ...app.settings.paused, ...(draft.paused ?? {}) },
  };
  const setCheckins = (patch: Partial<Settings['checkins']>) => save({ checkins: { ...s.checkins, ...patch } });
  const [checking2, setChecking2] = useState('');
  const lastCheckin = app.checkins[app.checkins.length - 1];
  const save = (patch: Partial<Settings>) => {
    setSaved('');
    setSaveError('');
    setDraft((d) => ({ ...d, ...patch }));
  };
  const changes: { key: string; section: Section; text: string }[] = [];
  for (const [k, v] of Object.entries(draft) as [keyof Settings, any][]) {
    const was = app.settings[k] as any;
    if (k === 'paused') {
      const name: Record<string, string> = { claude: 'Claude', codex: 'Codex', local: 'Local models', openrouter: 'OpenRouter' };
      for (const p of ALL_PROVIDERS) if (!!v?.[p] !== !!was?.[p]) changes.push({ key: `paused.${p}`, section: 'models', text: `${name[p]}: ${v?.[p] ? 'pause' : 'resume'}` });
      continue;
    }
    if (k === 'checkins') {
      const names: Record<string, string> = { mode: 'Check-ins', morning: 'Morning check-in', evening: 'Evening check-in', allClear: 'Tell me when all is clear' };
      const showC = (f: string, x: any) => (f === 'mode' ? ({ off: 'Off', morning: 'Every morning', twice: 'Morning and evening' } as any)[x] : f === 'allClear' ? (x ? 'yes' : 'no') : x);
      for (const f of ['mode', 'morning', 'evening', 'allClear'] as const)
        if (v?.[f] !== undefined && v[f] !== was[f]) changes.push({ key: `checkins.${f}`, section: 'phone', text: `${names[f]}: ${showC(f, was[f])} → ${showC(f, v[f])}` });
      continue;
    }
    if (k === 'models') {
      const name: Record<string, string> = { claude: 'Claude', codex: 'Codex', local: 'Local', openrouter: 'OpenRouter' };
      for (const p of ALL_PROVIDERS) {
        const before = catalog(p, was, app.health);
        const after = catalog(p, v, app.health);
        const turned = after.filter((m) => before.some((b) => b.id === m.id) && isOn(p, m, v) !== isOn(p, m, was));
        const on = turned.filter((m) => isOn(p, m, v)).map((m) => m.label);
        const off = turned.filter((m) => !isOn(p, m, v)).map((m) => m.label);
        const added = after.filter((m) => !before.some((b) => b.id === m.id)).map((m) => m.id);
        const removed = before.filter((m) => !after.some((a) => a.id === m.id)).map((m) => m.id);
        const parts = [on.length && `on ${on.join(', ')}`, off.length && `off ${off.join(', ')}`, added.length && `add ${added.join(', ')}`, removed.length && `remove ${removed.join(', ')}`].filter(
          Boolean,
        );
        if (parts.length) changes.push({ key: `models.${p}`, section: 'models', text: `${name[p]} models: ${parts.join('; ')}` });
      }
      continue;
    }
    if (k === 'quietHours') {
      if (v?.on !== was?.on) changes.push({ key: 'quietHours.on', section: 'phone', text: `Quiet hours: ${v?.on ? 'on' : 'off'}` });
      if (v?.from !== was?.from || v?.to !== was?.to) changes.push({ key: 'quietHours.time', section: 'phone', text: `Quiet hours: ${was?.from}–${was?.to} → ${v?.from}–${v?.to}` });
      if (v?.approvals !== was?.approvals)
        changes.push({ key: 'quietHours.approvals', section: 'phone', text: `Approvals during quiet hours: ${v?.approvals === 'hold' ? 'wait until morning' : 'still notify'}` });
      continue;
    }
    if (k === 'memoryReview') {
      if (v?.on !== was?.on) changes.push({ key: 'memoryReview.on', section: 'memory', text: `Nightly memory review: ${v?.on ? 'on' : 'off'}` });
      if (v?.at !== was?.at) changes.push({ key: 'memoryReview.at', section: 'memory', text: `Memory review time: ${was?.at} → ${v?.at}` });
      continue;
    }
    if (k === 'agentLimits') {
      const names: Record<string, [string, (x: number) => string]> = {
        minutes: ['Time per agent turn', (x) => (x ? `${x} min` : 'no limit')],
        toolCalls: ['Tool calls per agent turn', (x) => (x ? String(x) : 'no limit')],
        costUsd: ['Cost per Claude or OpenRouter agent turn', (x) => (x ? `$${x}` : 'no limit')],
      };
      for (const f of ['minutes', 'toolCalls', 'costUsd'] as const)
        if (v?.[f] !== undefined && v[f] !== was?.[f]) changes.push({ key: `agentLimits.${f}`, section: 'models', text: `${names[f][0]}: ${names[f][1](was?.[f])} → ${names[f][1](v[f])}` });
      continue;
    }
    if (k === 'connectors') {
      for (const c of ['email', 'calendar', 'airtable'] as const)
        if (v?.[c] !== undefined && v[c] !== was[c])
          changes.push({ key: `connectors.${c}`, section: 'email', text: `${{ email: 'Gmail', calendar: 'Google Calendar', airtable: 'Airtable' }[c]}: ${v[c] ? 'on' : 'off'}` });
      continue;
    }
    if (v === was) continue;
    changes.push({ key: k, section: SECTION_OF[k] ?? 'models', text: `${LABEL[k] ?? k}: ${show(k, was)} → ${show(k, v)}` });
  }
  const dirty = (id: Section) => changes.some((c) => c.section === id);
  const commit = async () => {
    setSaving(true);
    setSaveError('');
    try {
      await api('POST', '/settings', draft);
      setSaved(`Saved ${changes.length} change${changes.length === 1 ? '' : 's'}.`);
      setDraft({});
    } catch (e: any) {
      setSaveError(e.message);
    } finally {
      setSaving(false);
    }
  };
  const close = () => {
    if (changes.length && !confirm(`You have ${changes.length} unsaved change${changes.length === 1 ? '' : 's'}. Close without saving?`)) return;
    onClose();
  };
  // Same rule as the server: the loaded model, else the one used last, else the first; only models switched on.
  const lh = app.health.local;
  const localOn = (id: string) => modelState('local', id, s.models, app.health) !== 'off';
  const lm = (lh.models ?? []).filter(localOn);
  const autoLocal = (lh.loaded ?? []).filter(localOn)[0] || (s.lastLocalModel && lm.includes(s.lastLocalModel) ? s.lastLocalModel : '') || lm[0] || '';
  // Defaults that will reset on Save because their model is switched off.
  const offNow = (p: RealProvider, id: string) => !!id && modelState(p, id, s.models, app.health) === 'off';
  const resets = [
    (s.pmProvider === 'claude' || s.pmProvider === 'codex') && offNow(s.pmProvider, s.pmModel) && 'Chief’s model',
    offNow('claude', s.claudeWorkerModel) && 'the Claude agent model',
    offNow('codex', s.codexWorkerModel) && 'the Codex agent model',
    offNow('local', s.localModel) && 'the local model',
    offNow('openrouter', s.openrouterModel) && 'the OpenRouter model',
  ].filter(Boolean) as string[];
  // OpenRouter is offered once set up (or while something still points at it).
  const orOn = enabledModels('openrouter', s.models, app.health);
  const uses = (p: string) => s.pmProvider === p || s.defaultWorkerProvider === p;
  const providers: [string, string][] = [...PROVIDERS, ...(app.openrouter || uses('openrouter') ? [['openrouter', 'OpenRouter'] as [string, string]] : [])];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const recheck = async () => {
    setChecking(true);
    try {
      await api('POST', '/health');
    } finally {
      setChecking(false);
    }
  };

  return (
    <>
      <div className="scrim strong" onClick={close} />
      <section className="modal settings" role="dialog" aria-label="Settings">
        <header>
          <h2>Settings</h2>
          <button className="icon-btn ghost" onClick={close}>
            <X size={17} />
          </button>
        </header>

        <div className="settings-layout">
          <nav className="settings-nav">
            {SECTIONS.filter((x) => !app.mock || (x.id !== 'bots' && x.id !== 'n8n' && x.id !== 'models')).map((x) => (
              <button key={x.id} className={`settings-tab ${section === x.id ? 'on' : ''}`} onClick={() => setSection(x.id)}>
                <x.icon size={15} />
                <span>{x.title}</span>
                {dirty(x.id) && <i className="dirty-dot" title="Unsaved changes" />}
              </button>
            ))}
          </nav>
          <div className="modal-body settings-body">
            {section === 'models' && (
              <>
                <h3>
                  Subscriptions
                  <span className="h3-actions">
                    {!app.mock && (
                      <button
                        className="btn ghost small"
                        onClick={() => api('POST', '/setup/done', { done: false }).then(onClose)}
                        title="Walk through setup again: AI accounts, safety, connectors, extras"
                      >
                        Run setup again
                      </button>
                    )}
                    <button className="btn ghost small" onClick={recheck} disabled={checking}>
                      <RefreshCw size={12} className={checking ? 'rot' : ''} /> Check again
                    </button>
                  </span>
                </h3>
                <p className="hint">
                  Chief runs agents through the Claude Code and Codex command-line tools, so usage counts against the subscription each one is signed in with. OpenRouter is the exception: it’s pay per
                  use, from the credit on its key. Local models run on this computer through LM Studio and cost nothing. <b>Pause</b> stops Chief from giving one new work, without signing out: agents
                  already running on it finish their step, new work goes to another (or waits, for the local model), and Resume picks it all up again.
                </p>
                <div className="providers">
                  {(['claude', 'codex', 'local', 'openrouter'] as const).map((k) => {
                    // A server older than this screen doesn't report every provider yet.
                    const h = app.health[k] ?? { installed: false, loggedIn: false, version: '', detail: 'Restart Chief to use this' };
                    const lim = app.limits?.[k];
                    const limited = !!lim && lim.until > Date.now();
                    const ok = h.installed && h.loggedIn;
                    return (
                      <div key={k} className="provider-row">
                        <i className={`dot ${limited ? 'dot-warn' : ok ? 'dot-ok' : 'dot-off'}`} />
                        <div className="grow">
                          <b>
                            {k === 'claude' ? 'Claude (Claude Code)' : k === 'codex' ? 'OpenAI (Codex)' : k === 'local' ? 'Local models (LM Studio)' : 'OpenRouter (pay per use, through Claude Code)'}
                            {s.paused?.[k] && <span className="paused-tag">{k === 'local' && !(h.loaded?.length ?? 0) ? 'Stopped' : 'Paused'}</span>}
                          </b>
                          <span>{h.version || '—'}</span>
                        </div>
                        <button
                          className={`btn small ${s.paused?.[k] ? 'primary' : 'ghost'}`}
                          title={s.paused?.[k] ? 'Let Chief use it again' : 'Stop giving it new work, without disconnecting it'}
                          onClick={() => save({ paused: { ...s.paused, [k]: !s.paused?.[k] } })}
                        >
                          {s.paused?.[k] ? 'Resume' : 'Pause'}
                        </button>
                        {k === 'local' && (h.loaded?.length ?? 0) > 0 && (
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
                        )}
                        {limited ? (
                          <span className="provider-limit" title={lim.message}>
                            Usage limit reached · {lim.known ? 'resets' : 'tries again'} {fmtTime(lim.until)}
                            <button className="btn ghost small" onClick={() => api('POST', `/limits/${k}/clear`)}>
                              Try now
                            </button>
                          </span>
                        ) : (
                          <Detail text={h.detail} ok={ok} />
                        )}
                      </div>
                    );
                  })}
                </div>

                {!app.mock && (
                  <>
                    <h3>OpenRouter</h3>
                    <OpenRouterSetup app={app} />
                  </>
                )}

                {!app.mock && (
                  <>
                    <h3>Models</h3>
                    <p className="hint">Switch on the models Chief may use. Only these are offered below and when Chief picks a model for an agent.</p>
                    <ModelPicker app={app} prefs={s.models} onChange={(models) => save({ models })} />
                    {resets.length > 0 && <p className="hint warn">When you save, {resets.join(', ')} will go back to the default, because that model is switched off.</p>}
                  </>
                )}

                {app.outcomes && <TrackRecord app={app} />}

                {!app.mock && (
                  <div className="grid2">
                    <Field label="Chief runs on">
                      <Seg value={s.pmProvider} onChange={(v) => save({ pmProvider: v as any })} options={providers} />
                    </Field>
                    <Field label="Agents run on, by default">
                      <Seg value={s.defaultWorkerProvider} onChange={(v) => save({ defaultWorkerProvider: v as any })} options={providers} />
                    </Field>
                    <Field label="Chief’s model">
                      {s.pmProvider === 'local' || s.pmProvider === 'openrouter' ? (
                        <select disabled value="">
                          <option value="">Uses the {s.pmProvider === 'openrouter' ? 'OpenRouter' : 'local'} model below</option>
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
                      <ModelSelect
                        app={app}
                        prefs={s.models}
                        provider="local"
                        value={s.localModel}
                        empty={autoLocal ? `Auto (${autoLocal})` : 'No models found'}
                        onChange={(v) => save({ localModel: v })}
                      />
                    </Field>
                    {(app.openrouter || s.openrouterModel) && (
                      <Field label="OpenRouter model">
                        <ModelSelect
                          app={app}
                          prefs={s.models}
                          provider="openrouter"
                          value={s.openrouterModel}
                          empty={orOn[0] ? `Auto (${orOn[0].label})` : 'Switch some on above'}
                          onChange={(v) => save({ openrouterModel: v })}
                        />
                      </Field>
                    )}
                    <Field label="LM Studio server">
                      <Text value={s.localBaseUrl} placeholder="http://localhost:1234" onSave={(v) => save({ localBaseUrl: v })} />
                    </Field>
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
                )}

                {!app.mock && (
                  <div className="agent-limits">
                    <h4>Limits per agent turn</h4>
                    <p className="hint">
                      An agent that reaches one is stopped and Chief is told, so a stuck agent can’t run on. Each message to an agent starts a fresh allowance. Time spent waiting for your OK doesn’t
                      count. Cost applies to Claude agents and OpenRouter ones (priced at OpenRouter’s rates); Codex and local agents have no cost per turn. 0 means no limit.
                    </p>
                    <div className="grid3">
                      <Field label="Minutes">
                        <input type="number" min={0} max={1440} value={s.agentLimits.minutes} onChange={(e) => save({ agentLimits: { ...s.agentLimits, minutes: Number(e.target.value) } })} />
                      </Field>
                      <Field label="Tool calls">
                        <input type="number" min={0} max={5000} value={s.agentLimits.toolCalls} onChange={(e) => save({ agentLimits: { ...s.agentLimits, toolCalls: Number(e.target.value) } })} />
                      </Field>
                      <Field label="Cost (US$)">
                        <input
                          type="number"
                          min={0}
                          max={1000}
                          step={0.5}
                          value={s.agentLimits.costUsd}
                          onChange={(e) => save({ agentLimits: { ...s.agentLimits, costUsd: Number(e.target.value) } })}
                        />
                      </Field>
                    </div>
                    <label className="n8n-switch resume-switch">
                      <input type="checkbox" checked={s.resumeAfterRestart} onChange={(e) => save({ resumeAfterRestart: e.target.checked })} />
                      <span>
                        <b>Resume agents after a restart.</b> If Chief restarts (the Mac reboots, an update) while agents are working, they carry on by themselves, once each, if they were active in
                        the last 6 hours. They’re told what was already done, and steps that need your OK still ask.
                      </span>
                    </label>
                  </div>
                )}

                {!app.mock && <LocalSearch app={app} value={s.localSearch} onChange={(v) => save({ localSearch: v })} />}

                {!app.mock && (
                  <p className="hint local-hint">
                    When a local agent starts, Chief starts LM Studio’s server if it’s off and loads the model with a 32k context window if it isn’t already (Chief’s instructions and tools alone take
                    about 4k). Only one local agent runs at a time; others wait in the queue. Local agents read web pages with Chief’s own tools, and search through the choice above.
                  </p>
                )}

                {!app.mock && (
                  <>
                    <h3>When a subscription hits its usage limit</h3>
                    <div className="choices">
                      {FALLBACK.map((f) => (
                        <button key={f.id} className={`choice ${s.fallback === f.id ? 'on' : ''}`} onClick={() => save({ fallback: f.id })}>
                          <b>{f.title}</b>
                          <span>{f.body}</span>
                        </button>
                      ))}
                    </div>
                    <p className="hint">
                      An agent that moves starts a fresh conversation on the other provider, in the same folder, and is told to check what’s already done. Chief itself moves too, with the recent chat,
                      and goes back to {s.pmProvider === 'codex' ? 'Codex' : s.pmProvider === 'local' ? 'the local model' : s.pmProvider === 'openrouter' ? 'OpenRouter' : 'Claude'} once the limit
                      resets.
                    </p>
                  </>
                )}
              </>
            )}

            {section === 'safety' && (
              <>
                <h3>How much agents may do on their own</h3>
                <div className="choices">
                  {AUTONOMY.map((a) => (
                    <button key={a.id} className={`choice ${s.autonomy === a.id ? 'on' : ''} ${a.id === 'full' ? 'risky' : ''}`} onClick={() => save({ autonomy: a.id })}>
                      <b>{a.title}</b>
                      <span>{a.body}</span>
                    </button>
                  ))}
                </div>

                <h3>Ask me before risky steps</h3>
                <div className="choices two">
                  <button className={`choice ${s.approvals === 'risky' ? 'on' : ''}`} onClick={() => save({ approvals: 'risky' })}>
                    <b>Ask me</b>
                    <span>
                      Agents pause before pushing code, sending data out, installing software, deleting or writing outside the project, or changing system settings. You answer here or from your phone.
                    </span>
                  </button>
                  <button className={`choice ${s.approvals === 'off' ? 'on' : ''}`} onClick={() => save({ approvals: 'off' })}>
                    <b>Don’t ask</b>
                    <span>Risky steps are left to the setting above: refused on Careful, judged by Claude Code on Balanced, allowed on Unrestricted.</span>
                  </button>
                </div>
                {s.approvals === 'risky' && (
                  <Field label="If you don’t answer, skip the step after">
                    <Seg
                      value={String(s.approvalTimeoutMin)}
                      onChange={(v) => save({ approvalTimeoutMin: Number(v) })}
                      options={[
                        ['10', '10 min'],
                        ['30', '30 min'],
                        ['60', '1 hour'],
                        ['240', '4 hours'],
                      ]}
                    />
                  </Field>
                )}
                <p className="hint">Codex agents can’t pause to ask, so Chief uses Claude agents for work that may need a risky step.</p>
                {app.approvals.some((a) => a.status !== 'pending') && (
                  <>
                    <h3>Recent answers</h3>
                    <ApprovalHistory app={app} />
                  </>
                )}

                <FilesSettings s={s} save={save} />
              </>
            )}

            {section === 'bots' && !app.mock && <BotSettings app={app} />}
            {section === 'n8n' && !app.mock && <N8nSettings app={app} />}

            {section === 'email' && <ConnectorSettings app={app} />}

            {section === 'phone' && (
              <>
                <PhoneSettings app={app} phoneNotifications={s.phoneNotifications} onPhoneNotifications={(v) => save({ phoneNotifications: v })} />

                <h3>Check-ins</h3>
                <p className="hint">
                  Chief looks over everything (deadlines, stalled or failed work, steps waiting for your OK, today’s schedule) and tells you what needs you. The look-over itself costs nothing; Chief
                  only gets involved, and only messages you, when it finds something.
                </p>
                <div className="choices">
                  {(
                    [
                      ['off', 'Off', 'No check-ins. You can still ask: /checkin.'],
                      ['morning', 'Every morning', 'One look-over a day.'],
                      ['twice', 'Morning and evening', 'A second one at the end of the day.'],
                    ] as const
                  ).map(([id, title, body]) => (
                    <button key={id} className={`choice ${s.checkins.mode === id ? 'on' : ''}`} onClick={() => setCheckins({ mode: id })}>
                      <b>{title}</b>
                      <span>{body}</span>
                    </button>
                  ))}
                </div>
                {s.checkins.mode !== 'off' && (
                  <div className="grid2">
                    <Field label="Morning check-in">
                      <input type="time" value={s.checkins.morning} onChange={(e) => e.target.value && setCheckins({ morning: e.target.value })} />
                    </Field>
                    {s.checkins.mode === 'twice' && (
                      <Field label="Evening check-in">
                        <input type="time" value={s.checkins.evening} onChange={(e) => e.target.value && setCheckins({ evening: e.target.value })} />
                      </Field>
                    )}
                  </div>
                )}
                <label className="connector checkin-allclear">
                  <input type="checkbox" checked={s.checkins.allClear} onChange={(e) => setCheckins({ allClear: e.target.checked })} />
                  <span className="grow">
                    <b>Tell me when all is clear too</b>
                    <small>Otherwise a check-in with nothing to report stays quiet.</small>
                  </span>
                </label>
                <div className="checkin-status">
                  <span className="grow muted">
                    {lastCheckin ? `Last: ${new Date(lastCheckin.at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}, ${lastCheckin.summary}` : 'No check-ins yet.'}
                    {app.nextCheckin ? ` Next: ${new Date(app.nextCheckin).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.` : ''}
                  </span>
                  <button
                    className="btn ghost small"
                    onClick={async () => {
                      setChecking2('…');
                      const r: any = await api('POST', '/checkin', {});
                      setChecking2(r.woke ? 'Chief is looking into it; its note will appear in the chat.' : r.summary);
                    }}
                  >
                    Check in now
                  </button>
                </div>
                {checking2 && <p className="hint">{checking2}</p>}

                <h3>Desktop notifications</h3>
                <div className="choices">
                  {NOTIFY.map((n) => (
                    <button key={n.id} className={`choice ${s.notifications === n.id ? 'on' : ''}`} onClick={() => save({ notifications: n.id })}>
                      <b>{n.title}</b>
                      <span>{n.body}</span>
                    </button>
                  ))}
                </div>

                <h3>Quiet hours</h3>
                <p className="hint">
                  During quiet hours, notifications on this Mac and your phone wait, and arrive as one summary when they end. Reminders you set for a time still go off.
                  {s.quietHours.approvals === 'hold' && ' Held approvals can time out before morning (Settings › Safety sets how long they wait), and the agent then skips that step.'}
                </p>
                <div className="quiet-row">
                  <label className="n8n-switch">
                    <input type="checkbox" checked={s.quietHours.on} onChange={(e) => save({ quietHours: { ...s.quietHours, on: e.target.checked } })} />
                    <span>From</span>
                  </label>
                  <input type="time" value={s.quietHours.from} disabled={!s.quietHours.on} onChange={(e) => save({ quietHours: { ...s.quietHours, from: e.target.value } })} />
                  <span>to</span>
                  <input type="time" value={s.quietHours.to} disabled={!s.quietHours.on} onChange={(e) => save({ quietHours: { ...s.quietHours, to: e.target.value } })} />
                </div>
                <Field label="Steps waiting for your OK during quiet hours">
                  <Seg
                    value={s.quietHours.approvals}
                    onChange={(v) => save({ quietHours: { ...s.quietHours, approvals: v as 'through' | 'hold' } })}
                    options={[
                      ['through', 'Still notify me'],
                      ['hold', 'Wait until morning'],
                    ]}
                  />
                </Field>
              </>
            )}

            {section === 'memory' && (
              <>
                <ContextSize />
                <MemoryReview app={app} value={s.memoryReview} onChange={(v) => save({ memoryReview: v })} />
                <h3>What Chief remembers about you</h3>
                {app.memory.length === 0 ? (
                  <p className="hint">Nothing yet. Chief saves durable facts and preferences here as it learns them; you can also just tell it to remember something.</p>
                ) : (
                  <ul className="memory">
                    {app.memory.map((m, i) => (
                      <li key={i}>
                        <span>{m}</span>
                        <button className="icon-btn ghost" title="Forget" onClick={() => api('POST', '/memory', { memory: app.memory.filter((_, j) => j !== i) })}>
                          <Trash2 size={13} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="hint">Forgetting something takes effect right away.</p>
              </>
            )}
          </div>
        </div>

        <footer className={`settings-foot ${changes.length ? 'dirty' : ''}`}>
          <div className="grow settings-changes">
            {saveError ? (
              <span className="err">{saveError}</span>
            ) : changes.length ? (
              <>
                <b>
                  {changes.length} unsaved change{changes.length === 1 ? '' : 's'}
                </b>
                <ul>
                  {changes.map((c) => (
                    <li key={c.key}>
                      <button className="linkish" onClick={() => setSection(c.section)}>
                        {c.text}
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <span className="muted">{saved || (section === 'bots' || section === 'n8n' ? 'Buttons in this section take effect right away.' : 'Nothing changes until you press Save.')}</span>
            )}
          </div>
          <button className="btn ghost" disabled={!changes.length || saving} onClick={() => (setDraft({}), setSaveError(''))}>
            Discard
          </button>
          <button className="btn primary" disabled={!changes.length || saving} onClick={commit}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </footer>
      </section>
    </>
  );
}

/** How each model did on each kind of job: what Chief reads when it picks a model for a worker. */
function TrackRecord({ app }: { app: AppState }) {
  const rows = scorecard(app.outcomes);
  const money = (n: number) => (n === 0 ? '—' : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);
  return (
    <>
      <h3>Track record</h3>
      <p className="hint">
        How each model did on each kind of job over the last {WINDOW_DAYS} days. Chief reads this when it picks a model for a new agent, so models that do a kind of job well get picked for it more.
        Rate a finished agent’s result from its panel (👍 or 👎); Chief rates the reports it reviews too, but yours always count over its. Work that only moved to a model because another ran out of
        usage isn’t counted.
      </p>
      {rows.length ? (
        <div className="track-wrap">
          <table className="track">
            <thead>
              <tr>
                <th>Job</th>
                <th>Model</th>
                <th title="Agents of this kind on this model">Runs</th>
                <th title="Rated good / not good">👍 / 👎</th>
                <th title="Turns that ended in an error">Failed</th>
                <th title="Average tool calls per agent">Steps</th>
                <th title="Average minutes working per agent">Min</th>
                <th title="Money spent per use (OpenRouter only)">Cost</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.kind}|${r.provider}|${r.model}`}>
                  <td>{r.kind}</td>
                  <td title={`${r.provider}:${r.model}`}>
                    <span className="track-prov">{PROVIDER_LABEL[r.provider as RealProvider] ?? r.provider}</span> {r.model}
                  </td>
                  <td>{r.runs}</td>
                  <td>
                    <span className="good">{r.good}</span> / <span className="bad">{r.bad}</span>
                  </td>
                  <td className={r.failed ? 'bad' : ''}>{r.failed}</td>
                  <td>{r.avgSteps}</td>
                  <td>{r.avgMinutes}</td>
                  <td>{money(r.usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="hint">Nothing yet. It fills in as agents finish their jobs.</p>
      )}
      {(app.outcomes?.length ?? 0) > 0 && (
        <button className="btn small" onClick={() => confirm('Forget the whole track record? Chief will start learning from scratch.') && api('POST', '/outcomes/reset')}>
          <Trash2 size={13} /> Reset track record
        </button>
      )}
    </>
  );
}

/** Settings › Safety › Files: how big an attached file may be, and cleaning up old uploads. */
function FilesSettings({ s, save }: { s: Settings; save: (p: Partial<Settings>) => void }) {
  const [usage, setUsage] = useState<{ count: number; bytes: number } | null>(null);
  const [note, setNote] = useState('');
  const load = () =>
    fetch('/api/uploads-usage')
      .then((r) => (r.ok ? r.json() : null))
      .then((u) => u && typeof u.count === 'number' && setUsage(u))
      .catch(() => {});
  useEffect(() => {
    load();
  }, []);
  const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : n < 1024 ** 3 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`);
  const clean = async (days: number) => {
    if (!confirm(`Delete files you or a bot attached more than ${days} days ago? They’re deleted for good, not moved to the Trash. Files agents made are never touched.`)) return;
    try {
      const r = await api('POST', '/uploads/clean', { days });
      setNote(r.deleted ? `Deleted ${r.deleted} file${r.deleted === 1 ? '' : 's'} (${size(r.bytes)}).` : 'Nothing that old.');
      load();
    } catch (e: any) {
      setNote(e.message);
    }
  };
  return (
    <>
      <h3>Files</h3>
      <Field label="Largest file you can attach">
        <Seg
          value={String(s.uploadLimitMb ?? 50)}
          onChange={(v) => save({ uploadLimitMb: Number(v) })}
          options={[
            ['10', '10 MB'],
            ['50', '50 MB'],
            ['200', '200 MB'],
            ['500', '500 MB'],
          ]}
        />
      </Field>
      <Field label="Keep attached files">
        <Seg
          value={String(s.uploadsKeepDays ?? 0)}
          onChange={(v) => save({ uploadsKeepDays: Number(v) })}
          options={[
            ['0', 'Forever'],
            ['90', '90 days'],
            ['30', '30 days'],
          ]}
        />
      </Field>
      <p className="hint">
        Files you or a bot attach are saved in the project’s uploads folder (or Chief’s, for the main chat). With 30 or 90 days, Chief deletes older ones once a day; anything an agent changed recently
        is kept, and files agents made are never touched.
        {usage ? ` Right now: ${usage.count} file${usage.count === 1 ? '' : 's'}, ${size(usage.bytes)}.` : ''}
      </p>
      {usage && usage.count > 0 && (
        <div>
          <button className="btn small" onClick={() => clean(s.uploadsKeepDays || 30)}>
            <Trash2 size={13} /> Delete uploads older than {s.uploadsKeepDays || 30} days now
          </button>
        </div>
      )}
      {note && <p className="hint">{note}</p>}
    </>
  );
}

function Detail({ text, ok }: { text: string; ok: boolean }) {
  const parts = text.split('`');
  return <span className={`provider-detail ${ok ? 'ok' : ''}`}>{parts.map((p, i) => (i % 2 ? <code key={i}>{p}</code> : p))}</span>;
}

/** The nightly memory review: on/off and time (saved with Save), its suggestions (Keep/Skip, right away). */
function MemoryReview({ app, value, onChange }: { app: AppState; value: Settings['memoryReview']; onChange: (v: Settings['memoryReview']) => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const last = app.memoryReviews?.at(-1);
  const props = app.memoryProposals ?? [];
  const by = (b?: string) => (b === 'local' ? 'the local model' : b === 'claude' ? 'Claude Haiku' : b === 'codex' ? 'Codex' : (b ?? ''));
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setNote('');
    try {
      await fn();
    } catch (e: any) {
      setNote(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="memory-review">
      <h3>Nightly memory review</h3>
      <p className="hint">
        Each morning a model reads yesterday’s chat and suggests memory changes: new preferences, corrections, duplicates to drop. Nothing changes until you keep a suggestion. It uses the local model
        when it can (free, stays on this Mac), and otherwise Claude Haiku or Codex.
      </p>
      <div className="memory-review-row">
        <label className="n8n-switch">
          <input type="checkbox" checked={value.on} onChange={(e) => onChange({ ...value, on: e.target.checked })} />
          <span>Review every day at</span>
        </label>
        <input type="time" value={value.at} disabled={!value.on} onChange={(e) => onChange({ ...value, at: e.target.value })} />
        <button className="btn ghost small" disabled={busy} onClick={() => act(() => api('POST', '/memory/review', {}))}>
          {busy ? 'Reviewing…' : 'Review now'}
        </button>
      </div>
      {last && (
        <p className="hint">
          Last review {new Date(last.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}:{' '}
          {last.error ?? `${last.proposals} suggestion${last.proposals === 1 ? '' : 's'} from ${by(last.by)}`}
          {last.skipped?.length ? ` (${last.skipped.join('; ')})` : ''}.
          {last.error?.startsWith('No new conversation') && (
            <>
              {' '}
              It only reads chat since the last review.{' '}
              <button className="link-btn" disabled={busy} onClick={() => act(() => api('POST', '/memory/review', { days: 7 }))}>
                Look back over the last 7 days
              </button>
            </>
          )}
        </p>
      )}
      {note && <p className="hint">{note}</p>}
      {props.length > 0 && (
        <ul className="memory-proposals">
          {props.map((p) => (
            <li key={p.id} className={`mp-${p.kind}`}>
              <div className="grow">
                <small className="tag">{p.kind === 'add' ? 'New' : p.kind === 'update' ? 'Change' : 'Remove'}</small>
                {p.kind === 'update' && <span className="mp-old">{p.old}</span>}
                <span className={p.kind === 'remove' ? 'mp-old' : ''}>{p.kind === 'remove' ? p.old : p.text}</span>
                {p.why && <small className="muted">Why: {p.why}</small>}
              </div>
              <button className="btn small" disabled={busy} onClick={() => act(() => api('POST', `/memory/proposals/${p.id}`, { keep: true }))}>
                Keep
              </button>
              <button className="btn ghost small" disabled={busy} onClick={() => act(() => api('POST', `/memory/proposals/${p.id}`, { keep: false }))}>
                Skip
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What Chief reads at the start of every turn, so its growth is visible. */
function ContextSize() {
  const [c, setC] = useState<{ tokens: number; parts: { instructions: number; tools: number; status: number }; memories: number } | null>(null);
  useEffect(() => {
    fetch('/api/context')
      .then((r) => (r.ok ? r.json() : null))
      .then(setC)
      .catch(() => setC(null));
  }, []);
  if (!c) return null;
  const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  return (
    <p className={`hint context-size ${c.tokens > 20_000 ? 'warn' : ''}`}>
      Chief reads about <b>{k(c.tokens)} tokens</b> at the start of every turn: instructions {k(c.parts.instructions)}, tools {k(c.parts.tools)}, and the current status (projects, agents, memory){' '}
      {k(c.parts.status)}. Only your newest memories are included each time; Chief can search the rest.
    </p>
  );
}

const usd = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`;

/** OpenRouter's credit for the key, in a few words. */
export function openrouterCredit(o: AppState['openrouter'] | undefined): string {
  if (!o) return '';
  if (o.error) return `Credit unknown: ${o.error}`;
  if (typeof o.remaining === 'number') return `${usd(o.remaining)} left of the key’s ${usd(o.limit ?? 0)} limit`;
  if (typeof o.usage === 'number') return `${usd(o.usage)} spent · no limit on this key`;
  return 'Key saved';
}

/** OpenRouter: paste a key; Chief checks it with OpenRouter (which costs nothing) and keeps it. */
function OpenRouterSetup({ app }: { app: AppState }) {
  const [key, setKey] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState('');
  const o = app.openrouter ?? null;
  const call = async (what: string, body: object) => {
    setBusy(what);
    setNote(null);
    try {
      const r = await api('POST', '/openrouter', body);
      setNote({ ok: r.ok, text: r.message });
      if (what === 'save') setKey('');
    } catch (e: any) {
      setNote({ ok: false, text: e.message });
    } finally {
      setBusy('');
    }
  };
  const remove = () => {
    if (!confirm('Remove OpenRouter from Chief? Its key is deleted from this Mac’s Keychain. Your OpenRouter account and credit aren’t touched.')) return;
    call('off', { off: true });
  };
  return (
    <div className="coding-plan">
      <p className="hint">
        Pay as you go: one key and prepaid credit for hundreds of models from many companies (Gemini, Kimi, GLM, DeepSeek, Qwen, GPT and more). Every request spends credit, so Chief uses it only for
        agents put there on purpose, never as a fallback, and stops an agent at the cost limit per turn below. Claude Code is made for Claude, so some other models work better than others: Test one
        before relying on it.
      </p>
      <p className="hint">
        Make a key at{' '}
        <a href={OPENROUTER.keysPage} target="_blank" rel="noreferrer">
          openrouter.ai › Keys
        </a>{' '}
        and give it a <b>credit limit</b> there: that’s the surest cap on what Chief can spend. Prompts aren’t logged by OpenRouter by default; to keep providers that train on your data out, check{' '}
        <a href={OPENROUTER.privacyPage} target="_blank" rel="noreferrer">
          its privacy settings
        </a>
        .
      </p>
      {o && (
        <p className={`hint ${o.error ? 'warn' : ''}`}>
          <b>Credit:</b> {openrouterCredit(o)}
          {typeof o.limit !== 'number' && !o.error ? ' (set one at openrouter.ai › Keys)' : ''}{' '}
          <button className="btn ghost small" disabled={!!busy} onClick={() => call('credit', { credit: true })}>
            {busy === 'credit' ? 'Checking…' : 'Check again'}
          </button>
        </p>
      )}
      <div className="local-search-key">
        <input
          type="password"
          autoComplete="off"
          placeholder={o ? `Key saved (${o.key}); paste a new one to replace it` : 'OpenRouter key (sk-or-…)'}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && key.trim() && !busy && call('save', { key })}
        />
        <button className="btn small primary" disabled={!!busy || !key.trim()} onClick={() => call('save', { key })} title="Checks the key with OpenRouter (free), then saves it">
          {busy === 'save' ? 'Checking…' : 'Check and save'}
        </button>
        {o && (
          <button className="btn ghost small" disabled={!!busy} onClick={remove}>
            Remove
          </button>
        )}
      </div>
      {note && <p className={`hint ${note.ok ? '' : 'warn'}`}>{note.text}</p>}
    </div>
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
      <Field label="Web search for local and OpenRouter agents">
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
        Local and OpenRouter models can’t use Claude’s web search, so Chief searches for them and they read the pages with fetch_url. Searches go to {value === 'brave' ? 'Brave' : 'DuckDuckGo'}, not
        just this Mac.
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
            title={value !== saved ? 'Save first, then test' : 'Run one search'}
            onClick={() => run('/search/test', {}, (r) => (r.results.length ? `Works: ${r.results.map((x: any) => x.title).join(' · ')}` : 'No results.'))}
          >
            Test search
          </button>
          {value !== saved && <span className="muted">Save first, then test.</span>}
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

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function Seg({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <div className="seg">
      {options.map(([v, label]) => (
        <button key={v} className={v === value ? 'on' : ''} onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}

function Text({ value, placeholder, onSave }: { value: string; placeholder: string; onSave: (v: string) => void }) {
  return <input value={value} placeholder={placeholder} spellCheck={false} onChange={(e) => onSave(e.target.value)} />;
}
