import { useEffect, useRef, useState } from 'react';
import { Bot, Brain, Cpu, Globe, KeyRound, Plug, ShieldCheck, SlidersHorizontal, Smartphone, Sparkles, Trash2, X } from 'lucide-react';
import type { AppState, Settings } from '../shared/types';
import { api } from './store';
import { Field, Seg } from './bits';
import { FilesSettings } from './FilesSettings';
import { GeneralSettings } from './GeneralSettings';
import { AccountSettings } from './AccountSettings';
import { ModelSettings } from './ModelSettings';
import { SkillSettings } from './SkillSettings';
import { PhoneSettings } from './PhoneSettings';
import { BotSettings } from './BotSettings';
import { N8nSettings } from './N8nSettings';
import { BrowserSettings } from './BrowserSettings';
import { ConnectorSettings } from './Connectors';
import { SettingsFooter } from './SettingsFooter';
import { PastJobsSettings, pastJobsChanges } from './PastJobs';
import { ACP_MODEL_SETTING, ALL_PROVIDERS, PROVIDER_LABEL, catalog, isOn } from '../shared/models';

export const AUTONOMY: { id: Settings['autonomy']; title: string; body: string }[] = [
  {
    id: 'edits',
    title: 'Careful',
    body: 'Agents can read and edit files in their workspace. Shell commands and anything else that needs approval is refused, or asks you if Ask me is on.',
  },
  {
    id: 'auto',
    title: 'Balanced',
    body: 'Claude agents use Claude Code’s auto mode, which judges each action; Codex agents are sandboxed to their workspace.',
  },
  { id: 'full', title: 'Unrestricted', body: 'All permission checks and sandboxes are off. Agents can run anything your user account can.' },
];

type Section = 'general' | 'accounts' | 'models' | 'safety' | 'memory' | 'connectors' | 'skills' | 'browser' | 'phone' | 'automations';

/** Two groups: Chief itself, and what it connects to. Each tab is about one thing. */
const SECTIONS: { id: Section; title: string; icon: typeof Cpu; group: 'Chief' | 'Connections' }[] = [
  { id: 'general', title: 'General', icon: SlidersHorizontal, group: 'Chief' },
  { id: 'accounts', title: 'AI accounts', icon: KeyRound, group: 'Chief' },
  { id: 'models', title: 'Models', icon: Cpu, group: 'Chief' },
  { id: 'safety', title: 'Safety', icon: ShieldCheck, group: 'Chief' },
  { id: 'memory', title: 'Memory', icon: Brain, group: 'Chief' },
  { id: 'connectors', title: 'Connectors', icon: Plug, group: 'Connections' },
  { id: 'skills', title: 'Skills', icon: Sparkles, group: 'Connections' },
  { id: 'browser', title: 'Browser', icon: Globe, group: 'Connections' },
  { id: 'phone', title: 'Phone', icon: Smartphone, group: 'Connections' },
  { id: 'automations', title: 'Bots and n8n', icon: Bot, group: 'Connections' },
];

/** How each setting reads in the list of unsaved changes. */
const LABEL: Partial<Record<keyof Settings, string>> = {
  pmProvider: 'Chief runs on',
  defaultWorkerProvider: 'Agents run on',
  pmModel: 'Chief’s model',
  claudeWorkerModel: 'Claude agent model',
  codexWorkerModel: 'Codex agent model',
  localModel: 'Local model',
  ...Object.fromEntries(Object.entries(ACP_MODEL_SETTING).map(([id, k]) => [k, `${(PROVIDER_LABEL as Record<string, string>)[id]} model`])),
  localBaseUrl: 'LM Studio server',
  localSearch: 'Web search for local agents',
  resumeAfterRestart: 'Resume agents after a restart',
  checkUpdates: 'Look for new versions',
  maxConcurrentAgents: 'Agents working at once',
  fallback: 'When a subscription runs out',
  usageReserve: 'Before a subscription runs out',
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
  localBaseUrl: 'accounts',
  localSearch: 'models',
  maxConcurrentAgents: 'models',
  resumeAfterRestart: 'models',
  fallback: 'accounts',
  usageReserve: 'accounts',
  autonomy: 'safety',
  approvals: 'safety',
  approvalTimeoutMin: 'safety',
  uploadLimitMb: 'safety',
  uploadsKeepDays: 'safety',
  connectors: 'connectors',
  notifications: 'general',
  phoneNotifications: 'phone',
  checkins: 'general',
  checkUpdates: 'general',
};
function show(k: keyof Settings, v: unknown): string {
  if (v === '' || v == null) return k === 'localModel' || (Object.values(ACP_MODEL_SETTING) as string[]).includes(k) ? 'Auto' : 'CLI default';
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
  if (k === 'usageReserve') return Number(v) ? `Move work at ${v}%` : 'Only when it runs out';
  if (k === 'approvals' && v === 'off') return 'Don’t ask';
  if (k === 'checkUpdates') return v ? 'Once a day' : 'Off';
  if (k === 'uploadLimitMb') return `${v} MB`;
  if (k === 'uploadsKeepDays') return Number(v) ? `${v} days` : 'Forever';
  if (k === 'approvalTimeoutMin') return Number(v) >= 60 ? `${Number(v) / 60} hour${Number(v) > 60 ? 's' : ''}` : `${v} min`;
  return named[String(v)] ?? (PROVIDER_LABEL as Record<string, string>)[String(v)] ?? String(v);
}

export function SettingsModal({ app, onClose }: { app: AppState; onClose: () => void }) {
  // Opened on the phone (through the Tailscale address): what matters there comes first.
  const onPhone = !!app.remote.host && location.hostname === app.remote.host;
  const [section, setSection] = useState<Section>(onPhone ? 'phone' : 'general');
  // Every change saves itself, a moment after the last one (so typing a number or a time sends it
  // once). Until the server's settings show it, the change is kept here so the screen doesn't jump
  // back; if the server refuses it (a safety change you didn't confirm on the Mac), it's dropped
  // and the old setting shows again.
  const [draft, setDraft] = useState<Partial<Settings>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState('');
  const pending = useRef<Partial<Settings>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const s: Settings = {
    ...app.settings,
    ...draft,
    connectors: { ...app.settings.connectors, ...(draft.connectors ?? {}) },
    checkins: { ...app.settings.checkins, ...(draft.checkins ?? {}) },
    paused: { ...app.settings.paused, ...(draft.paused ?? {}) },
  };
  /** What a set of changes means, in words: shown once they're saved. */
  const describe = (patch: Partial<Settings>) => {
    const changes: { key: string; section: Section; text: string }[] = [];
    for (const [k, v] of Object.entries(patch) as [keyof Settings, any][]) {
      const was = app.settings[k] as any;
      if (k === 'paused') {
        const name: Record<string, string> = { ...PROVIDER_LABEL, local: 'Local models' };
        for (const p of ALL_PROVIDERS) if (!!v?.[p] !== !!was?.[p]) changes.push({ key: `paused.${p}`, section: 'accounts', text: `${name[p]}: ${v?.[p] ? 'pause' : 'resume'}` });
        continue;
      }
      if (k === 'checkins') {
        const names: Record<string, string> = { mode: 'Check-ins', morning: 'Morning check-in', evening: 'Evening check-in', allClear: 'Tell me when all is clear' };
        const showC = (f: string, x: any) => (f === 'mode' ? ({ off: 'Off', morning: 'Every morning', twice: 'Morning and evening' } as any)[x] : f === 'allClear' ? (x ? 'yes' : 'no') : x);
        for (const f of ['mode', 'morning', 'evening', 'allClear'] as const)
          if (v?.[f] !== undefined && v[f] !== was[f]) changes.push({ key: `checkins.${f}`, section: 'general', text: `${names[f]}: ${showC(f, was[f])} → ${showC(f, v[f])}` });
        continue;
      }
      if (k === 'models') {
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
          if (parts.length) changes.push({ key: `models.${p}`, section: 'models', text: `${PROVIDER_LABEL[p]} models: ${parts.join('; ')}` });
        }
        continue;
      }
      if (k === 'quietHours') {
        if (v?.on !== was?.on) changes.push({ key: 'quietHours.on', section: 'general', text: `Quiet hours: ${v?.on ? 'on' : 'off'}` });
        if (v?.from !== was?.from || v?.to !== was?.to) changes.push({ key: 'quietHours.time', section: 'general', text: `Quiet hours: ${was?.from}–${was?.to} → ${v?.from}–${v?.to}` });
        if (v?.approvals !== was?.approvals)
          changes.push({ key: 'quietHours.approvals', section: 'general', text: `Approvals during quiet hours: ${v?.approvals === 'hold' ? 'wait until morning' : 'still notify'}` });
        continue;
      }
      if (k === 'memoryReview') {
        if (v?.on !== was?.on) changes.push({ key: 'memoryReview.on', section: 'memory', text: `Nightly memory review: ${v?.on ? 'on' : 'off'}` });
        if (v?.at !== was?.at) changes.push({ key: 'memoryReview.at', section: 'memory', text: `Memory review time: ${was?.at} → ${v?.at}` });
        continue;
      }
      if (k === 'pastJobs') {
        for (const text of pastJobsChanges(v, was)) changes.push({ key: `pastJobs.${text}`, section: 'memory', text });
        continue;
      }
      if (k === 'agentLimits') {
        const names: Record<string, [string, (x: number) => string]> = {
          minutes: ['Time per agent turn', (x) => (x ? `${x} min` : 'no limit')],
          toolCalls: ['Tool calls per agent turn', (x) => (x ? String(x) : 'no limit')],
          costUsd: ['Cost per Claude, OpenRouter or Stav agent turn', (x) => (x ? `$${x}` : 'no limit')],
        };
        for (const f of ['minutes', 'toolCalls', 'costUsd'] as const)
          if (v?.[f] !== undefined && v[f] !== was?.[f]) changes.push({ key: `agentLimits.${f}`, section: 'models', text: `${names[f][0]}: ${names[f][1](was?.[f])} → ${names[f][1](v[f])}` });
        continue;
      }
      if (k === 'connectors') {
        for (const c of ['email', 'calendar', 'airtable'] as const)
          if (v?.[c] !== undefined && v[c] !== was[c])
            changes.push({ key: `connectors.${c}`, section: 'connectors', text: `${{ email: 'Gmail', calendar: 'Google Calendar', airtable: 'Airtable' }[c]}: ${v[c] ? 'on' : 'off'}` });
        continue;
      }
      if (v === was) continue;
      changes.push({ key: k, section: SECTION_OF[k] ?? 'models', text: `${LABEL[k] ?? k}: ${show(k, was)} → ${show(k, v)}` });
    }
    return changes;
  };
  const flush = async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const sent = pending.current;
    pending.current = {};
    if (!Object.keys(sent).length) return;
    const said = describe(sent).map((c) => c.text);
    setSaving(true);
    try {
      await api('POST', '/settings', sent);
      setSaveError('');
      setSaved(said.length ? `Saved: ${said.join('; ')}` : 'Saved.');
      // In case the server stored it slightly differently (a number tidied), stop holding it soon anyway.
      setTimeout(() => drop(sent), 1500);
    } catch (e: any) {
      setSaved('');
      setSaveError(e.message);
      // Refused: show the setting as it really is again.
      drop(sent);
    } finally {
      setSaving(false);
    }
  };
  /** Stop holding these changes (unless they were changed again since). */
  function drop(sent: Partial<Settings>) {
    setDraft((d) => {
      const n = { ...d };
      for (const k of Object.keys(sent) as (keyof Settings)[]) if (!(k in pending.current)) delete n[k];
      return n;
    });
  }
  const save = (patch: Partial<Settings>) => {
    setSaveError('');
    setDraft((d) => ({ ...d, ...patch }));
    pending.current = { ...pending.current, ...patch };
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 500);
  };
  // Once the server's settings show a change, it no longer needs holding here.
  useEffect(() => {
    setDraft((d) => {
      const n = { ...d };
      let changed = false;
      for (const k of Object.keys(d) as (keyof Settings)[])
        if (!(k in pending.current) && JSON.stringify(app.settings[k]) === JSON.stringify(d[k])) {
          delete n[k];
          changed = true;
        }
      return changed ? n : d;
    });
  }, [app.settings]);
  // Closing sends anything still waiting.
  const close = () => {
    void flush();
    onClose();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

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
            {(['Chief', 'Connections'] as const).map((g) => (
              <div key={g} className="settings-group">
                <div className="settings-group-title">{g}</div>
                {SECTIONS.filter((x) => x.group === g && (!app.mock || (x.id !== 'automations' && x.id !== 'models'))).map((x) => (
                  <button key={x.id} className={`settings-tab ${section === x.id ? 'on' : ''}`} onClick={() => setSection(x.id)}>
                    <x.icon size={15} />
                    <span>{x.title}</span>
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <div className="modal-body settings-body">
            {section === 'general' && <GeneralSettings app={app} s={s} save={save} />}
            {section === 'accounts' && <AccountSettings app={app} s={s} save={save} onClose={onClose} />}
            {section === 'models' && !app.mock && <ModelSettings app={app} s={s} save={save} />}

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
                    <span>Risky steps are left to the setting above: refused on Careful, judged by Claude Code on Balanced, allowed on Unrestricted. Codex agents on Careful can then only read.</span>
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
                <p className="hint">
                  Codex agents can’t pause to ask: their step is blocked until you answer, then they try it again. Chief prefers Claude for work that may need several risky steps.
                </p>
                <FilesSettings s={s} save={save} />
              </>
            )}

            {section === 'connectors' && <ConnectorSettings app={app} />}
            {section === 'skills' && <SkillSettings app={app} />}
            {section === 'browser' && <BrowserSettings app={app} />}
            {section === 'phone' && <PhoneSettings app={app} phoneNotifications={s.phoneNotifications} onPhoneNotifications={(v) => save({ phoneNotifications: v })} />}
            {section === 'automations' && !app.mock && (
              <>
                <BotSettings app={app} />
                <N8nSettings app={app} />
              </>
            )}

            {section === 'memory' && (
              <>
                <ContextSize />
                <MemoryReview app={app} value={s.memoryReview} onChange={(v) => save({ memoryReview: v })} />
                <PastJobsSettings app={app} value={s.pastJobs} onChange={(v) => save({ pastJobs: v })} />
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

        <SettingsFooter saving={saving} saved={saved} error={saveError} />
      </section>
    </>
  );
}

/** The nightly memory review: on/off and time, and its suggestions (Keep/Skip). */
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
