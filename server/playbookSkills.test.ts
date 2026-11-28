// Run with: npm test (or npx tsx server/playbookSkills.test.ts)
// A playbook made into a skill: a copy the user looks over first, for the agents they choose,
// that never changes by itself when the playbook does.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-pbskill-test-'));
process.env.CHIEF_HOME = path.join(tmp, 'home');
process.env.CHIEF_MOCK = '1';
let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${JSON.stringify(got)}`);
};
const refused = async (fn: () => unknown, re: RegExp, label: string) => {
  let msg = '';
  try {
    await fn();
  } catch (e: any) {
    msg = e.message;
  }
  t(label, re.test(msg), msg);
};

const { state } = await import('./store.ts');
const oneShot = await import('./oneShot.ts');
const sk = await import('./skills.ts');
const pb = await import('./playbooks.ts');
const ps = await import('./playbookSkills.ts');
const { playbookSkills } = await import('../shared/playbookSkill.ts');
const status = () => playbookSkills(state.playbooks, state.skills)[0];
const { workerSystem } = await import('./prompts.ts');

const ready = { installed: true, loggedIn: true, version: '', detail: '', models: ['qwen'] };
state.health = { claude: { ...ready }, codex: { ...ready }, local: { ...ready } } as any;
let modelSaw = '';
oneShot.models.local = async (prompt) => {
  modelSaw = prompt;
  return JSON.stringify({ summary: 'Compares products.', concerns: [] });
};

const slug = pb.savePlaybook({
  name: 'Quick product comparison: "budget" edition',
  description: 'Three picks with prices and links.',
  useWhen: 'When the user wants to compare a kind of product under a budget.',
  body: '1. Find five candidates on two review sites.\n2. Check prices on the shop pages.\n\nPitfall: sponsored lists.',
});
pb.getPlaybook(slug, true); // used once, so its header has bookkeeping

// ---- what the SKILL.md holds
const md = ps.playbookSkillMd(pb.getPlaybook(slug));
const parsed = sk.parseSkill(md, 'x');
t('the skill has the playbook’s name, quotes and colon and all', parsed.name === 'Quick product comparison: "budget" edition', parsed);
t(
  'its description leads with when to use it, without doubling "when"',
  parsed.description === 'Use when the user wants to compare a kind of product under a budget. Three picks with prices and links.',
  parsed,
);
t('the steps are all there, under a heading', md.includes('# Quick product comparison') && md.includes('Pitfall: sponsored lists.'));
t('Chief’s bookkeeping stays in the playbook', !/uses:|last_used|reviewed|flagged|created:/.test(md), md);

// ---- the review, like every other skill
t('nothing is added before the review', state.skills.length === 0);
const r = await sk.startReview(ps.gatherFromPlaybook(slug));
t('it becomes a review, with a safety read', r.source === 'playbook' && r.origin === `playbook:${slug}` && r.safety?.summary === 'Compares products.' && modelSaw.includes('Pitfall'), r);
t('still nothing added while it waits', state.skills.length === 0 && !(fs.existsSync(sk.SKILLS_DIR) && fs.readdirSync(sk.SKILLS_DIR).length));
t('the list shows it isn’t a skill yet', status().skill === undefined && !status().changed);
await refused(() => ps.gatherFromPlaybook('no-such-thing'), /No playbook/, 'an unknown playbook is refused');
await refused(() => ps.gatherFromPlaybook('../state'), /isn't a playbook name/, 'a path instead of a name is refused');

// ---- who gets it
state.projects.push({ id: 'p1', name: 'Shopping', status: 'active' } as any, { id: 'p2', name: 'Taxes', status: 'active' } as any);
const s = sk.addSkill(r.id, { projects: ['p1'] });
const agent = (projectId?: string) => ({ id: 'a', cwd: '/tmp/w', provider: 'local', projectId }) as any;
const proj = (id: string) => state.projects.find((x) => x.id === id)!;
t('adding saves it as a skill', fs.readFileSync(path.join(sk.SKILLS_DIR, s.slug, 'SKILL.md'), 'utf8') === md && s.source === 'playbook');
t('only the agents chosen get it', workerSystem(agent('p1'), proj('p1')).includes('Use when the user wants to compare') && !workerSystem(agent('p2'), proj('p2')).includes('Quick product'));
t('the list shows it’s a skill now, unchanged', status().skill === s.slug && !status().changed);

// ---- a copy: changes to the playbook wait for the user
pb.getPlaybook(slug, true);
pb.markReviewed(slug);
t('using or reviewing the playbook isn’t a change', !status().changed);
pb.savePlaybook({ slug, name: 'Quick product comparison: "budget" edition', body: '1. Find five candidates.\n2. Check prices.\n3. Note the return policy.' }, 'update');
t('Chief changing the playbook doesn’t change the skill', fs.readFileSync(path.join(sk.SKILLS_DIR, s.slug, 'SKILL.md'), 'utf8') === md);
t('…the list says the playbook changed', status().changed);
const again = await sk.startReview(ps.gatherFromPlaybook(slug));
t('updating it is a fresh review of the same skill', again.replaces === s.slug && again.text.includes('return policy'));
sk.addSkill(again.id);
t(
  'after Update, the skill has the new steps and keeps who gets it',
  fs.readFileSync(path.join(sk.SKILLS_DIR, s.slug, 'SKILL.md'), 'utf8').includes('return policy') && JSON.stringify(state.skills.find((x) => x.slug === s.slug)?.scope) === '{"projects":["p1"]}',
);
t('…and it’s up to date again', !status().changed && state.skills.length === 1);
// ---- the app's routes
const express = (await import('express')).default;
const { skillRouter } = await import('./listRoutes.ts');
const web = express().use(express.json()).use('/api', skillRouter);
const server = web.listen(0, '127.0.0.1');
await new Promise((ok) => server.once('listening', ok));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
const posted = await fetch(`${base}/skills/review`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from: 'playbook', slug }) });
const viaApp = await posted.json();
t('the app makes a review from a playbook, and adds nothing', posted.ok && viaApp.source === 'playbook' && viaApp.replaces === s.slug && state.skills.length === 1, viaApp);
sk.dismissReview(viaApp.id);
server.close();

const file = path.join(pb.PLAYBOOKS, `${slug}.md`);
fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('3. Note the return policy.', '3. Note the return policy.\n4. Check it ships here.'));
t('an edit made in another editor the same day counts as a change too', pb.listPlaybooks()[0].hash !== state.skills[0].playbookHash);
pb.deletePlaybook(slug);
t('deleting the playbook leaves the skill', fs.existsSync(path.join(sk.SKILLS_DIR, s.slug, 'SKILL.md')) && state.skills.length === 1);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
