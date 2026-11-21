// Run with: npx tsx server/filesearch.test.ts
// Chief's own read-only file search (for when it runs on a model other than Claude), the tools
// those models get, and the check that Claude Code still offers them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-filesearch-test-'));

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const { findFiles, searchFiles } = await import('./filesearch.ts');
const { BARE_TOOLS, missingBareTools } = await import('./providers.ts');
const { callTool } = await import('./tools.ts');
const { state } = await import('./store.ts');

// A project folder with a few files, a key file, and folders search should skip.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-fs-project-'));
const put = (rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
put('notes/plan.md', 'Trip plan\nHotel: Venetian\n');
put('notes/old/ideas.md', 'Maybe Tuscany Suites\n');
put('src/app.ts', 'export const hotel = "Venetian";\n');
put('.env', 'API_KEY=Venetian-secret\n');
put('id_rsa', 'PRIVATE KEY Venetian\n');
put('node_modules/lib/index.js', 'Venetian in a dependency\n');
put('.git/config', 'Venetian in git\n');
fs.writeFileSync(path.join(root, 'image.bin'), Buffer.from([0, 1, 2, 86, 101, 110, 101, 116, 105, 97, 110]));

const all = findFiles('**/*', undefined, root);
const names = all.files.map((f) => path.relative(root, f)).sort();
t(
  'finds the project’s files',
  ['image.bin', 'notes/old/ideas.md', 'notes/plan.md', 'src/app.ts'].every((n) => names.includes(n)),
  names,
);
t('skips key files, node_modules and .git', !names.some((n) => n === '.env' || n === 'id_rsa' || n.startsWith('node_modules') || n.startsWith('.git')), names);
t('a pattern narrows it', findFiles('**/*.md', undefined, root).count === 2);
t(
  'a folder relative to the project',
  findFiles('*.md', 'notes', root)
    .files.map((f) => path.basename(f))
    .join() === 'plan.md',
);

const hits = searchFiles('venetian', undefined, root);
t('search finds text, case-insensitive, as file:line', hits.matches.sort().join(' | ') === 'notes/plan.md:2: Hotel: Venetian | src/app.ts:1: export const hotel = "Venetian";', hits.matches);
t('search never shows key files, dependencies, git or binary files', !hits.matches.some((m) => /\.env|id_rsa|node_modules|\.git|image\.bin/.test(m)));
t('search can be limited to some files', searchFiles('venetian', undefined, root, '**/*.ts').matches.length === 1);
t('case-sensitive when asked', searchFiles('venetian', undefined, root, undefined, false).matches.length === 0);
t('a broken regular expression is searched as plain text', searchFiles('Hotel: (', undefined, root).matches.length === 0);

for (const [label, folder] of [
  ['the keys folder', '~/.ssh'],
  ['the whole disk', '/'],
  ['the home folder', '~'],
  ['a missing folder', 'nope/nothing'],
] as const) {
  let threw = '';
  try {
    findFiles('*', folder, root);
  } catch (e: any) {
    threw = e.message;
  }
  t(`refuses ${label}`, !!threw, threw);
}

// Through Chief's tools, starting in the project it's talking about.
state.projects = [{ id: 'p1', name: 'Trip', description: '', status: 'active', path: root, notes: '', createdAt: 0, updatedAt: 0 }];
state.pmActiveThread = 'p1';
const viaTool = JSON.parse(await callTool('search_files', { query: 'Tuscany' }));
t('search_files starts in the current project’s folder', viaTool.matches?.[0] === 'notes/old/ideas.md:1: Maybe Tuscany Suites', viaTool);
const viaFind = JSON.parse(await callTool('find_files', { pattern: '**/*.ts' }));
t('find_files too', viaFind.count === 1 && viaFind.files[0].endsWith('src/app.ts'), viaFind);

// Claude Code's slim mode, which local, plan and OpenRouter agents run in.
t('the tools those agents need', BARE_TOOLS.join() === 'Bash,Edit,Read');
t('all offered: nothing missing', missingBareTools(['Bash', 'Edit', 'Read', 'mcp__web__fetch_url']).length === 0);
t('a future Claude Code without Bash or Edit is caught', missingBareTools(['Read']).join() === 'Bash,Edit');
t('couldn’t tell: no false alarm', missingBareTools(null).length === 0);

fs.rmSync(root, { recursive: true, force: true });
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
