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

if (fails) process.exit(1);
