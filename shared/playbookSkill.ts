import type { PlaybookInfo, SkillInfo } from './types';

/** Where a skill made from a playbook says it came from. */
export const playbookOrigin = (slug: string) => `playbook:${slug}`;

/** Each playbook, for "From a playbook": the skill made from it, if any, and whether the playbook
 *  says something new since (being used or reviewed isn't a change). */
export function playbookSkills(playbooks: PlaybookInfo[], skills: SkillInfo[]) {
  return playbooks.map((p) => {
    const s = skills.find((x) => x.source === 'playbook' && x.origin === playbookOrigin(p.slug));
    return { slug: p.slug, name: p.name, description: (p.useWhen || p.description).slice(0, 240), skill: s?.slug, changed: !!s && s.playbookHash !== p.hash };
  });
}
export type PlaybookSkill = ReturnType<typeof playbookSkills>[number];
