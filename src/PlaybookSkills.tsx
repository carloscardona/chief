import { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { AppState } from '../shared/types';
import { type PlaybookSkill, playbookSkills } from '../shared/playbookSkill';
import { api } from './store';

/** Every playbook's skill status, from the app's state. */
export const usePlaybookSkills = (app: AppState): PlaybookSkill[] => playbookSkills(app.playbooks, app.skills ?? []);

/** Make a review of this playbook as a skill; it waits in Settings › Skills. */
export const reviewPlaybook = (slug: string) => api('POST', '/skills/review', { from: 'playbook', slug });

/** "From a playbook" in Settings › Skills › Add a skill. */
export function PlaybookPicker({ list, busy, review }: { list: PlaybookSkill[]; busy: string; review: (slug: string) => void }) {
  return (
    <ul className="sk-mac">
      {list.length === 0 && <li className="muted">No playbooks yet. After a job goes well, Chief offers to save how it was done as a playbook.</li>}
      {list.map((p) => (
        <li key={p.slug}>
          <div className="grow">
            <b>{p.name}</b> {p.skill && <small className="muted">{p.changed ? 'a skill · the playbook changed since' : 'a skill already'}</small>}
            <small className="sk-desc">{p.description}</small>
          </div>
          <button className="btn ghost small" disabled={!!busy || (!!p.skill && !p.changed)} onClick={() => review(p.slug)}>
            {!p.skill ? 'Look it over' : p.changed ? 'Look at the update' : 'Up to date'}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** On a playbook in Playbooks: make it a skill (or update the skill), after a review in Settings › Skills. */
export function MakeSkillButton({ app, slug, onError }: { app: AppState; slug: string; onError: (msg: string) => void }) {
  const list = usePlaybookSkills(app);
  const [state, setState] = useState<'' | 'busy' | 'sent'>('');
  useEffect(() => setState(''), [slug]);
  const p = list.find((x) => x.slug === slug);
  const waiting = (app.skillReviews ?? []).some((r) => r.source === 'playbook' && r.origin === `playbook:${slug}`);
  if (!p) return null;
  if (state === 'sent' || waiting) return <small className="muted pb-skill-note">Waiting for you in Settings › Skills</small>;
  if (p.skill && !p.changed) return <small className="muted pb-skill-note">A skill too</small>;
  return (
    <button
      className="btn ghost small"
      disabled={state === 'busy'}
      title="Workers on any model can then follow it directly. You look it over and choose which agents get it first."
      onClick={() => {
        setState('busy');
        onError('');
        reviewPlaybook(slug).then(
          () => setState('sent'),
          (e) => {
            setState('');
            onError(e.message);
          },
        );
      }}
    >
      <Sparkles size={12} /> {state === 'busy' ? 'Reading it…' : p.skill ? 'Update skill' : 'Make it a skill'}
    </button>
  );
}
