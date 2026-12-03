import type { Settings } from '../shared/types';

const CHOICES: { v: number; title: string; body: string }[] = [
  { v: 80, title: 'At 80%', body: 'Leaves the most room for your own use of Claude or Codex.' },
  { v: 90, title: 'At 90%', body: 'Uses most of the plan, and stops starting new work just before the end.' },
  { v: 0, title: 'Only when it runs out', body: 'New work starts there until the plan says it’s used up.' },
];

/** Settings › AI accounts: when new work moves off a subscription that's nearly used up. */
export function UsageReserve({ s, save }: { s: Settings; save: (p: Partial<Settings>) => void }) {
  const cur = s.usageReserve ?? 90;
  return (
    <>
      <h3>Before a subscription runs out</h3>
      <div className="choices">
        {CHOICES.map((c) => (
          <button key={c.v} className={`choice ${cur === c.v ? 'on' : ''}`} onClick={() => save({ usageReserve: c.v })}>
            <b>{c.title}</b>
            <span>{c.body}</span>
          </button>
        ))}
      </div>
      <p className="hint">
        Claude Code and Codex tell Chief how much of each usage window is used (the 5-hour and weekly limits). Past this point, new agents and Chief’s next reply start on another provider, following
        the setting above; agents already working finish where they are. {s.fallback === 'off' ? 'With “Wait for the reset” chosen above, nothing moves early.' : ''}
      </p>
    </>
  );
}
