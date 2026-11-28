// A playbook as a skill. Only Chief reads playbooks; workers get what Chief copies into their
// briefs. Made into a skill, a playbook's steps reach workers on any model directly.
//
// It's a copy, made the way every skill is: it becomes a review the user looks over (the whole
// SKILL.md and a safety read) and nothing is added until they press Add. Chief changes playbooks
// on its own, so a later change never reaches the skill by itself: the skill keeps the playbook's
// fingerprint from when it was made, Settings shows that the playbook changed, and updating it is
// a fresh review (shared/playbookSkill.ts).
import { playbookOrigin } from '../shared/playbookSkill.ts';
import { getPlaybook } from './playbooks.ts';
import { type Gathered, gatherUpload } from './skills.ts';

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The SKILL.md a playbook becomes: its name, when to use it, and its steps. Chief's own
 *  bookkeeping (uses, review dates, problems) stays in the playbook. */
export function playbookSkillMd(p: { name: string; description: string; useWhen: string; body: string }): string {
  // "Use when" leads, since an agent picks a skill by it; "When the user asks…" isn't doubled.
  const useWhen = oneLine(p.useWhen)
    .replace(/^(use\s+)?when:?\s*/i, '')
    .replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())
    .replace(/\.$/, '');
  const description = [useWhen && `Use when ${useWhen}.`, oneLine(p.description)].filter(Boolean).join(' ') || oneLine(p.name);
  // JSON strings are valid YAML, so colons and quotes in a name can't break the header.
  const head = `---\nname: ${JSON.stringify(oneLine(p.name))}\ndescription: ${JSON.stringify(description)}\n---\n\n`;
  const body = p.body.trim();
  return `${head}${body.startsWith('#') ? '' : `# ${oneLine(p.name)}\n\n`}${body}\n`;
}

/** A playbook gathered as a skill, ready for the review. */
export function gatherFromPlaybook(slug: string): Gathered {
  const p = getPlaybook(slug);
  return { ...gatherUpload(playbookSkillMd(p), 'SKILL.md'), source: 'playbook', origin: playbookOrigin(slug), playbookHash: p.hash };
}
