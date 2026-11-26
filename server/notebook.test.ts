// Run with: npx tsx server/notebook.test.ts
// Project notebooks: the file format, edits by hand, secrets, flags blocking tasks, workers'
// report lines, the brief digest and check-ins.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-notebook-test-'));
process.env.CHIEF_HOME = home;
process.env.CHIEF_MOCK = '1';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};
const fails_ = (f: () => unknown) => {
  try {
    f();
    return '';
  } catch (e: any) {
    return String(e.message);
  }
};

const { state } = await import('./store.ts');
const nbk = await import('./notebook.ts');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-nb-proj-'));
const now = Date.now();
state.projects.push({ id: 'pr_v', name: 'Vegas trip', description: '', status: 'active', path: dir, notes: 'Has Hilton Diamond status through 2027.', createdAt: now, updatedAt: now });
state.tasks.push({ id: 'tk_h', projectId: 'pr_v', title: 'Book hotel', description: '', status: 'todo', notes: '', createdAt: now, updatedAt: now } as any);
state.tasks.push({ id: 'tk_x', projectId: 'pr_other', title: 'Elsewhere', description: '', status: 'todo', notes: '', createdAt: now, updatedAt: now } as any);
const file = path.join(dir, 'NOTEBOOK.md');
const p = () => state.projects.find((x) => x.id === 'pr_v')!;
const nb = () => nbk.readNotebook(p());

// ---- migration of the old free-text notes
t('first read moves Project.notes into the notebook', nb().notes === 'Has Hilton Diamond status through 2027.' && p().notes === '' && fs.existsSync(file));

// ---- adding and the file format
const d1 = nbk.addNote('pr_v', 'decision', 'Stay at Tuscany Suites', 'cheapest near Sphere', 'user');
const f1 = nbk.addNote('pr_v', 'fact', 'John Mayer at Sphere, Sat Apr 10, 8:00 PM (livenation.com)', undefined, 'agent ag_1');
nbk.addNote('pr_v', 'shipped', 'trip-plan.md — day-by-day plan', undefined, 'chief');
t('ids per kind', d1 === 'd1' && f1 === 'f1', [d1, f1]);
const raw = fs.readFileSync(file, 'utf8');
t(
  'the file has the sections and readable lines',
  /## Decisions\n- \[d1\] \d{4}-\d{2}-\d{2} · Stay at Tuscany Suites · why: cheapest near Sphere · user/.test(raw) && /## Facts\n- \[f1\]/.test(raw),
  raw,
);
t('it reads back the same', nb().entries.length === 3 && nb().entries.find((e) => e.id === 'f1')?.source === 'agent ag_1');

// ---- superseding a decision
const d2 = nbk.reviseNote('pr_v', 'd1', { text: 'Stay at the Venetian', why: 'walk to Sphere' }, 'user');
const old = nb().entries.find((e) => e.id === 'd1');
t(
  'changing a decision adds a new one and keeps the old, superseded',
  d2 === 'd2' && old?.superseded === 'd2' && nb().entries.find((e) => e.id === 'd2')?.text === 'Stay at the Venetian',
  nb().entries,
);
t('superseded decisions are crossed out in the file', /~~Stay at Tuscany Suites~~ · why: cheapest near Sphere · superseded by d2/.test(fs.readFileSync(file, 'utf8')));
nbk.reviseNote('pr_v', 'd2', { remove: true }, 'user');
t('removing a decision withdraws it', nb().entries.find((e) => e.id === 'd2')?.superseded === 'withdrawn');

// ---- edits by hand
const handEdited = fs.readFileSync(file, 'utf8').replace('## Facts\n', '## Facts\n- [f7] 2026-11-01 · Resort fee is $45/night · user\nRemember to ask about early check-in\n');
await new Promise((r) => setTimeout(r, 15));
fs.writeFileSync(file, handEdited);
t(
  'a hand edit is picked up',
  nb().entries.some((e) => e.id === 'f7' && e.text === 'Resort fee is $45/night'),
);
const f8 = nbk.addNote('pr_v', 'fact', 'Sphere doors open at 7 PM', undefined, 'chief');
t('new ids continue after hand-written ones', f8 === 'f8', f8);
t('lines Chief can’t parse survive a rewrite', fs.readFileSync(file, 'utf8').includes('Remember to ask about early check-in'));

// ---- secrets
for (const [text, what] of [
  ['Card 4111 1111 1111 1111 for the deposit', 'card'],
  ['Hilton password: hunter22', 'password'],
  ['Key sk-ant-abcdefghijklmnopqrstuvwx', 'API key'],
] as const)
  t(`secrets refused: ${what}`, /looks like it contains/.test(fails_(() => nbk.addNote('pr_v', 'fact', text, undefined, 'chief'))));
t('ordinary numbers are fine (a phone number, a date, a price)', !fails_(() => nbk.addNote('pr_v', 'fact', 'Hotel desk (702) 555-0142, check-in 2026-04-09, $189/night', undefined, 'chief')));

// ---- flags
const fl = nbk.raiseFlag('pr_v', 'Need the Hilton login to check award rates', 'user', 'tk_h', 'chief');
const task = () => state.tasks.find((x) => x.id === 'tk_h')!;
t('raising a flag on a task blocks it', fl === '!1' && task().status === 'blocked', task().status);
t('a task from another project is refused', /another project/.test(fails_(() => nbk.raiseFlag('pr_v', 'x', 'user', 'tk_x', 'chief'))));
const fl2 = nbk.raiseFlag('pr_v', 'Waiting for Hilton to reply about the suite upgrade', 'external', 'tk_h', 'chief');
nbk.resolveFlag('pr_v', fl, 'User logged in; 3 award nights available', 'user');
t('resolving one of two flags keeps the task blocked', task().status === 'blocked');
nbk.resolveFlag('pr_v', fl2, 'Hilton confirmed the upgrade', 'chief');
t('resolving the last flag unblocks the task', task().status === 'todo', task().status);
const resolved = nb().entries.find((e) => e.id === fl);
t('the resolution is kept', resolved?.status === 'resolved' && resolved.resolution === 'User logged in; 3 award nights available' && !!resolved.resolvedOn);
t('resolving twice is refused', /already resolved/.test(fails_(() => nbk.resolveFlag('pr_v', fl, 'again', 'user'))));
t('“Done” needs no typing', nbk.userResolution('done', '') === 'Done (the user marked it done)' && nbk.userResolution('done', 'booked it') === 'Done: booked it');
t('“Dismiss” says plainly not to pursue it', /^Dismissed by the user, not needed: don't pursue it$/.test(nbk.userResolution('dismissed', '  ')));
t('a typed answer is kept as it is', nbk.userResolution(undefined, 'Yes, 4 seats') === 'Yes, 4 seats' && nbk.userResolution(undefined, '') === '');
const fl3 = nbk.raiseFlag('pr_v', 'Check the Virgin account for award seats', 'user', 'tk_h', 'chief');
nbk.resolveFlag('pr_v', fl3, nbk.userResolution('dismissed', ''), 'user');
t('a dismissed flag is closed and its task unblocked', nb().entries.find((e) => e.id === fl3)?.status === 'resolved' && task().status === 'todo', task().status);

// ---- workers' report lines
fs.writeFileSync(path.join(dir, 'hotels.md'), '# Hotels\n');
const agent: any = { id: 'ag_w', projectId: 'pr_v', taskId: 'tk_h', name: 'Hotel researcher' };
const report = `I compared six hotels.

FACT: Venetian resort fee is $55/night (venetianlasvegas.com)
FACT: Sphere doors open at 7 PM
- FACT: Harrah's is 15 minutes' walk from Sphere
SHIPPED: hotels.md — six hotels compared
SHIPPED: ../../etc/passwd — nope
SHIPPED: missing.md — not there
FLAG (waiting on user): Which loyalty program should get the points?`;
const filed = nbk.fileReport(agent, report);
t('report lines are filed and Chief is told', /2 facts/.test(filed) && /1 shipped/.test(filed) && /1 flag/.test(filed), filed);
t('a fact already in the notebook isn’t added twice', nb().entries.filter((e) => e.text === 'Sphere doors open at 7 PM').length === 1);
t('SHIPPED outside the folder or missing is refused', /Not filed/.test(filed) && !nb().entries.some((e) => /passwd|missing/.test(e.text)), filed);
t(
  'shipped entries name the file',
  nb().entries.some((e) => e.kind === 'shipped' && e.text === 'hotels.md — six hotels compared' && e.source === 'agent ag_w'),
);
t('a FLAG line blocks the agent’s task', task().status === 'blocked' && nb().entries.some((e) => e.kind === 'flag' && e.status === 'open' && e.task === 'tk_h'));
const many = Array.from({ length: 9 }, (_, i) => `FACT: Unique fact number ${i}`).join('\n');
const capped = nbk.fileReport(agent, many);
t('at most 5 facts per report', /5 facts/.test(capped), capped);

// ---- a real report: Markdown links, bold, a linked file path (from the first live run)
fs.writeFileSync(path.join(dir, 'sphere-logistics.md'), '# Sphere\n');
const realReport = `FACT: Sphere is at 255 Sands Ave., Las Vegas, NV 89169. Ticketmaster lists the April 10, 2027 show at 8:00 p.m. PDT. Sphere’s John Mayer FAQ publishes a 90-minute lead time, yielding **6:30 p.m. PDT doors**. [Sphere FAQ](https://www.thesphere.com/shows/john-mayer) · [Ticketmaster](https://www.ticketmaster.com/john-mayer-live-at-sphere-las-vegas-nevada-04-10-2027/event/1700653837DAD4F6)
FACT: Sphere designates **Manhattan St. and Westchester Dr.** for both drop-off and pickup. The Venetian and Palazzo connect to Sphere by an indoor bridge. Allow roughly **½ mile and 15–20 minutes**, depending on starting point and crowds. [Sphere transportation](https://www.thesphere.com/plan-your-visit/transportation-and-parking) · [The Venetian](https://www.venetianlasvegas.com/entertainment/sphere-at-the-venetian.html) · [Visit Las Vegas](https://www.visitlasvegas.com/experience/post/las-vegas-sphere-everything-you-need-to-know/)
SHIPPED: [sphere-logistics.md](${path.join(dir, 'sphere-logistics.md')}) — One-page guide with verified hotel pickup points and post-show tips for avoiding crowds and surge pricing.`;
const realFiled = nbk.fileReport({ ...agent, id: 'ag_real', taskId: undefined }, realReport);
t('a real Markdown report files both facts and the linked file', /2 facts/.test(realFiled) && /1 shipped/.test(realFiled) && !/Not filed/.test(realFiled), realFiled);
const doors = nb().entries.find((e) => e.kind === 'fact' && /6:30 p\.m\. PDT doors/.test(e.text));
t('… as plain text: no bold, links as label (site)', !!doors && !/\*\*|\]\(/.test(doors.text) && /Sphere FAQ \(thesphere\.com\)/.test(doors.text), doors?.text);
t(
  '… a long fact is shortened, not refused',
  nb().entries.some((e) => e.kind === 'fact' && /Manhattan St/.test(e.text) && e.text.length <= 480),
);
t(
  '… the linked file is shipped by its name',
  nb().entries.some((e) => e.kind === 'shipped' && e.text.startsWith('sphere-logistics.md — One-page guide')),
);
t('a URL with a key-like path isn’t a secret', nbk.looksSecret('see https://www.ticketmaster.com/x/event/1700653837DAD4F6AbCdEfGhIjKlMnOpQr') === null);
t('a real key outside a URL still is', nbk.looksSecret('token Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7c') !== null);

// ---- the brief digest and the snapshot
const digest = nbk.briefDigest(p());
t('the brief starts with open blockers', digest.startsWith('Open blockers:') && /loyalty program/.test(digest), digest.slice(0, 120));
t('superseded decisions are left out of the brief', !/Tuscany/.test(digest));
for (let i = 0; i < 60; i++) nbk.addNote('pr_v', 'fact', `Filler fact ${i} with some extra words to take up space in the brief`, undefined, 'chief');
const big = nbk.briefDigest(p());
t('the brief is capped at about 3,000 characters', big.length <= nbk.BRIEF_CAP && big.length > 2000, big.length);
const snap = nbk.snapshotLines(p());
t(
  'the snapshot counts entries and lists open flags',
  /notebook: 0 decisions, \d+ facts, \d+ shipped, 1 open flag/.test(snap[0]) && snap.some((l) => /^ {2}flag !\d+ open since/.test(l)),
  snap.slice(0, 2),
);

// ---- check-ins
const { review } = await import('./checkins.ts');
const found = review(Date.now());
const flagsGroup = found.find((g) => g.section === 'Open flags (blockers)')?.items ?? [];
t('check-ins list open flags', flagsGroup.length === 1 && /waiting on user/.test(flagsGroup[0]), flagsGroup);
t('a task blocked by a flag isn’t listed again under Blocked tasks', !(found.find((g) => g.section === 'Blocked tasks')?.items ?? []).some((i) => i.includes('tk_h')));

// ---- an unreadable file is never written
fs.writeFileSync(file, 'Someone replaced this with free text.\nNo sections at all.\n');
await new Promise((r) => setTimeout(r, 15));
t('an unreadable file shows an error', !!nb().error, nb().error);
t('… and nothing is written to it', /couldn’t read/.test(fails_(() => nbk.addNote('pr_v', 'fact', 'x', undefined, 'chief'))) && fs.readFileSync(file, 'utf8').startsWith('Someone replaced this'));
t('… and workers’ lines are skipped quietly', nbk.fileReport(agent, 'FACT: something') === '');

// ---- tools
const { callTool } = await import('./tools.ts');
fs.writeFileSync(file, '');
fs.rmSync(file);
const r = JSON.parse(await callTool('note', { project_id: 'pr_v', kind: 'decision', text: 'Leave Fri Apr 9', why: 'cheaper overall' }));
t('the note tool records as Chief', r.id === 'd1' && nb().entries[0].source === 'chief', r);
const read = JSON.parse(await callTool('read_notebook', { project_id: 'pr_v' }));
t('read_notebook returns the entries', read.entries?.[0]?.text === 'Leave Fri Apr 9');
await callTool('update_project', { project_id: 'pr_v', notes: 'Prefers aisle seats.' });
t('update_project notes write the Notes section', nb().notes === 'Prefers aisle seats.' && p().notes === '');

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
