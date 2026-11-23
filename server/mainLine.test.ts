// Run with: npx tsx server/mainLine.test.ts
// The main chat's line about work that came back in a project's conversation.
import { gist, mainLine } from './mainLine.ts';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const reply = '**Top pick: Uplift V3 Essential, $399 on sale** (normally $469).\n\nDetails:\n- 46" top\n- [uplift](https://example.com)';
t('the first paragraph, without markdown', gist(reply) === 'Top pick: Uplift V3 Essential, $399 on sale (normally $469).', gist(reply));
t('a heading is skipped', gist('## Result\n\nIt works.') === 'It works.', gist('## Result\n\nIt works.'));
t('links keep their text', gist('See [the report](https://example.com/r).') === 'See the report.');
const long = 'First sentence is here and says the main thing clearly. ' + 'More words follow on and on '.repeat(20);
t('a long one ends at a sentence', gist(long) === 'First sentence is here and says the main thing clearly.', gist(long));
const run = 'word '.repeat(100);
t('…or at a word, with an ellipsis', gist(run).endsWith('…') && gist(run).length <= 221, gist(run));
t('the line names the project', mainLine('Standing desk', reply, ['Researcher finished']).startsWith('Standing desk: Top pick'));
t('no reply: what came back, once each', mainLine('Desk', '', ['Researcher finished', 'Researcher finished', 'Checker failed']) === 'Desk: Researcher finished, Checker failed');
t('nothing at all: "update"', mainLine('Desk', '  ', []) === 'Desk: update');

// ---- one line per piece of work: a newer answer for the same project replaces the older line
const { replacedResults } = await import('../shared/results.ts');
const evs = [
  { id: 'a', kind: 'notice', thread: 'desk', result: true },
  { id: 'b', kind: 'notice', thread: 'trip', result: true },
  { id: 'c', kind: 'notice', thread: 'desk', result: true },
  { id: 'u', kind: 'user' },
  { id: 'd', kind: 'notice', thread: 'desk', result: true },
  { id: 'n', kind: 'notice', thread: 'desk' },
];
const gone = replacedResults(evs);
t('the newer desk line replaces the older one', gone.has('a') && !gone.has('c'), [...gone]);
t('another project’s line stays', !gone.has('b'));
t('after you write in the main chat, a new line doesn’t replace the earlier one', !gone.has('d') && !gone.has('c'));
t('other notices are never hidden', !gone.has('n'));

if (fails) process.exit(1);
