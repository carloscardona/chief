// First-run setup's steps: what each is (required, already set for you, or optional), where its
// choices live in Settings, and the summary shown before Chief opens. Every choice is saved the
// moment it's made, so "Continue" always means "keep what's shown".
import type { Settings } from './types.ts';

export type StepKind = 'intro' | 'required' | 'preset' | 'optional' | 'summary';
export interface SetupStep {
  id: 'welcome' | 'accounts' | 'safety' | 'connectors' | 'extras' | 'phone' | 'done';
  /** Short name for the step bar. */
  label: string;
  kind: StepKind;
  /** Where the same choices are in Settings. */
  where?: string;
}

export const SETUP_STEPS: SetupStep[] = [
  { id: 'welcome', label: 'Welcome', kind: 'intro' },
  { id: 'accounts', label: 'Account', kind: 'required', where: 'Settings › Models' },
  { id: 'safety', label: 'Safety', kind: 'preset', where: 'Settings › Safety' },
  { id: 'connectors', label: 'Connectors', kind: 'optional', where: 'Settings › Connectors' },
  { id: 'extras', label: 'Extras', kind: 'preset', where: 'Settings › Phone & alerts and Settings › Models' },
  { id: 'phone', label: 'Phone', kind: 'optional', where: 'Settings › Phone & alerts' },
  { id: 'done', label: 'Summary', kind: 'summary' },
];

/** The tag at the top of a step. */
export const KIND_TAG: Partial<Record<StepKind, string>> = {
  required: 'Needed before Chief can answer · you can add it later',
  preset: 'Recommended settings already chosen',
  optional: 'Optional · starts off',
};

type Ready = { installed?: boolean; loggedIn?: boolean } | undefined;
const isReady = (h: Ready) => !!h?.installed && !!h?.loggedIn;

/** The main button's words: always the truth about what pressing it does. */
export function primaryLabel(step: SetupStep['id'], o: { accountReady: boolean; phoneOn: boolean }): string {
  if (step === 'welcome') return 'Get started';
  if (step === 'accounts' && !o.accountReady) return 'Continue without an AI account';
  if (step === 'phone' && !o.phoneOn) return 'Set up later';
  if (step === 'done') return 'Open Chief';
  return 'Continue';
}

const AUTONOMY_NAME: Record<Settings['autonomy'], string> = { edits: 'Careful', auto: 'Balanced', full: 'Unrestricted' };
/** "08:00" → "8:00", "18:30" → "18:30". */
const time = (t: string) => t.replace(/^0(\d)/, '$1');

export interface SummaryInput {
  settings: Pick<Settings, 'autonomy' | 'approvals' | 'checkins'>;
  health: { claude?: Ready; codex?: Ready; local?: Ready };
  /** Connectors that are on, by name, with what they may do. */
  connectors: { name: string; mode: 'off' | 'read' | 'edit' }[];
  phoneOn: boolean;
}

/** What's set, one line per step, for the summary before Chief opens. */
export function setupSummary(x: SummaryInput): { step: SetupStep['id']; label: string; value: string }[] {
  const s = x.settings;
  const accounts = [isReady(x.health.claude) ? 'Claude ✓' : 'Claude not set up', isReady(x.health.codex) ? 'Codex ✓' : 'Codex not set up'].join(' · ');
  const on = x.connectors.filter((c) => c.mode !== 'off');
  const c = s.checkins;
  const checkin = c.mode === 'off' ? 'off' : c.mode === 'morning' ? `every morning at ${time(c.morning)}` : `mornings at ${time(c.morning)} and evenings at ${time(c.evening)}`;
  return [
    { step: 'accounts', label: 'AI accounts', value: accounts },
    { step: 'safety', label: 'Safety', value: `${AUTONOMY_NAME[s.autonomy]}, ${s.approvals === 'risky' ? 'asks you before risky steps' : 'doesn’t ask before risky steps'}` },
    { step: 'connectors', label: 'Connectors', value: on.length ? on.map((c) => `${c.name} (${c.mode === 'edit' ? 'read + changes' : 'read'})`).join(', ') : 'none on' },
    { step: 'extras', label: 'Daily check-in', value: checkin },
    { step: 'extras', label: 'Local models', value: isReady(x.health.local) ? 'LM Studio ready' : 'not set up' },
    { step: 'phone', label: 'Phone', value: x.phoneOn ? 'on' : 'not set up' },
  ];
}
