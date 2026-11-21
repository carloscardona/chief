// Run with: npx tsx server/playbooks.test.ts
// Playbook reviews: which ones a check-in raises, once per reason, and what clears them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-playbooks-test-'));
process.env.CHIEF_HOME = home;
process.env.CHIEF_MOCK = '1';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const DAY = 86_400_000;
const now = Date.now();
const iso = (daysAgo: number) => new Date(now - daysAgo * DAY).toISOString();
const ymd = (daysAgo: number) => new Date(now - daysAgo * DAY).toLocaleDateString('en-CA');
const dir = path.join(home, 'playbooks');
fs.mkdirSync(dir, { recursive: true });
const write = (slug: string, head: Record<string, string | number>) =>
  fs.writeFileSync(
    path.join(dir, `${slug}.md`),
    `---\n${Object.entries({ name: slug, ...head })
      .map(([k, v]) => `${k}: ${v}`)
      .join('\n')}\n---\n\n## Steps\n1. Do it.\n`,
  );

// fresh: made last week, used once
write('fresh', { created: ymd(7), updated: ymd(7), uses: 1, last_used: ymd(2) });
// stale: used 5 times, last looked over 70 days ago
write('stale', { created: ymd(200), updated: ymd(70), uses: 5, last_used: ymd(3), reviewed: iso(70) });
// unused: made 120 days ago, never used
write('unused', { created: ymd(120), updated: ymd(120), uses: 0 });
// problem: an agent failed on it after it was last reviewed
write('broken', { created: ymd(10), updated: ymd(10), uses: 2, last_used: ymd(1), reviewed: iso(10), last_problem: iso(1), last_problem_note: 'agent "Booker" failed: site changed' });
// an old problem, reviewed since
write('fixed', { created: ymd(30), updated: ymd(30), uses: 2, last_used: ymd(5), reviewed: iso(2), last_problem: iso(5), last_problem_note: 'old' });

const pb = await import('./playbooks.ts');
const { state } = await import('./store.ts');

const kinds = () => Object.fromEntries(pb.listPlaybooks().map((p) => [p.slug, p.review?.kind ?? 'none']));
let k = kinds();
t('fresh: nothing to review', k.fresh === 'none', k);
t('stale: used often, not looked over in 60+ days', k.stale === 'stale', k);
t('unused: not used in 90+ days', k.unused === 'unused', k);
t('broken: problem since the last review', k.broken === 'problem', k);
t('fixed: a problem reviewed since is cleared', k.fixed === 'none', k);
t('the reason reads well', /hit a problem on its last run \(.*\): agent "Booker" failed: site changed/.test(pb.listPlaybooks().find((p) => p.slug === 'broken')!.review!.text));

// ---- check-ins raise each reason once
const { review, runCheckin } = await import('./checkins.ts');
let found = review(now);
const section = (name: string) => found.find((g) => g.section === name)?.items ?? [];
t('check-in: "Playbooks to review" lists stale and broken', section('Playbooks to review').length === 2, section('Playbooks to review'));
t('check-in: unused ones in their own quiet group', section('Playbooks not used in a while').length === 1, section('Playbooks not used in a while'));
const run = runCheckin('now');
t('check-in: a playbook needing review wakes Chief', run.woke === true);
found = review(now);
t('check-in: the same reasons aren’t raised again', !section('Playbooks to review').length && !section('Playbooks not used in a while').length, found);
t('Playbooks screen still shows them until looked at', kinds().stale === 'stale' && kinds().broken === 'problem');

// ---- a new problem is a new reason
pb.recordProblem('broken', 'Chief had to skip step 3');
found = review(now);
t(
  'a new problem is raised again',
  section('Playbooks to review').some((i) => /skip step 3/.test(i)),
  section('Playbooks to review'),
);

// ---- clearing
pb.markReviewed('broken');
pb.markReviewed('stale');
k = kinds();
t('Looks fine clears the flag', k.broken === 'none' && k.stale === 'none', k);
const raw = fs.readFileSync(path.join(dir, 'stale.md'), 'utf8');
t('the file keeps its uses and steps', /uses: 5/.test(raw) && /## Steps/.test(raw));

pb.recordProblem('fresh', 'a step failed');
t('Chief updating a playbook after a problem counts as its fix', kinds().fresh === 'problem');
pb.savePlaybook({ slug: 'fresh', name: 'fresh', body: '## Steps\n1. Do it better.' }, 'update');
t('… and clears it', kinds().fresh === 'none');

const editedFrom = pb.playbookFile('unused');
pb.writePlaybookFile('unused', editedFrom.replace('1. Do it.', '1. Do it differently.'));
t('editing it yourself counts as a review', kinds().unused === 'none', kinds());
t('… and keeps your text', /Do it differently/.test(pb.playbookFile('unused')));

pb.savePlaybook({ name: 'Brand new', body: '## Steps\n1. Go.' }, 'create');
t('a new playbook starts looked over', !!pb.listPlaybooks().find((p) => p.slug === 'brand-new')?.reviewedAt);

// ---- agents started while following a playbook carry it
const { callTool } = await import('./tools.ts');
pb.newTurn();
await callTool('get_playbook', { name: 'stale' });
const out = JSON.parse(await callTool('spawn_agent', { name: 'Follower', prompt: 'x', why_model: 'test' }));
t('spawn: the agent records the playbook it follows', state.agents.find((a) => a.id === out.agent_id)?.playbook === 'stale');
await callTool('flag_playbook', { name: 'stale', problem: 'The booking site moved' });
t('flag_playbook records a problem', kinds().stale === 'problem');

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
