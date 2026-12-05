// Run with: npm test (or npx tsx server/filePreview.test.ts)
// Which files open in Chief's own preview (shared/preview.ts): Markdown formatted, text as it is,
// anything else in the browser as before; a long file is cut with a note.
import { previewKind, previewText, splitPaths, withoutComments } from '../shared/preview.ts';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${JSON.stringify(got)}`);
};

t('an agent’s plan in Markdown is shown formatted', previewKind('/Users/alex/.chief/workspaces/_scratch/meal-plan.md') === 'markdown');
t('…whatever the case of its name', previewKind('/tmp/README.MD') === 'markdown');
t('plain text is shown as it is', previewKind('~/notes/log.txt') === 'text' && previewKind('/p/data.csv') === 'text' && previewKind('/p/package.json') === 'text');
t('a page still opens in the browser', previewKind('/p/index.html') === null);
t('…and so do pictures and PDFs', previewKind('/p/logo.png') === null && previewKind('/p/report.pdf') === null);
t('a file with no extension isn’t previewed', previewKind('/p/Makefile') === null);
t('nor a hidden file named like one', previewKind('/p/.md') === null);
t('a folder named .md doesn’t count', previewKind('/p/x.md/notes') === null);

t('a short file is shown whole', JSON.stringify(previewText('# Plan')) === '{"text":"# Plan","cut":false}');
const long = previewText('a'.repeat(50), 10);
t('a long one is cut, and says so', long.text.length === 10 && long.cut);

// Paths written as plain text (a notebook entry, a note) become links.
const parts = (s: string) => JSON.stringify(splitPaths(s));
t(
  'a path in a sentence is found, without the full stop',
  parts('Saved at ~/.chief/workspaces/x/NOTEBOOK.md.') === JSON.stringify([{ text: 'Saved at ' }, { path: '~/.chief/workspaces/x/NOTEBOOK.md' }, { text: '.' }]),
  parts('Saved at ~/.chief/workspaces/x/NOTEBOOK.md.'),
);
t('…and in brackets or quotes', parts('(see "/Users/alex/plan.md")') === JSON.stringify([{ text: '(see "' }, { path: '/Users/alex/plan.md' }, { text: '")' }]));
t('two paths in one line are both found', splitPaths('/a/one.md and /a/two.txt').filter((p) => 'path' in p).length === 2);
t('a page or a folder isn’t made a link', parts('/p/index.html and /p/src/') === JSON.stringify([{ text: '/p/index.html and /p/src/' }]));
t('a web address isn’t taken for a path', parts('https://example.com/readme.md') === JSON.stringify([{ text: 'https://example.com/readme.md' }]));
t('text with no path is left alone', parts('No decisions yet.') === JSON.stringify([{ text: 'No decisions yet.' }]));

t('Chief’s hidden notes in a Markdown file aren’t shown', withoutComments('# Notebook\n\n<!-- Kept by Chief. -->\n## Facts') === '# Notebook\n\n## Facts');

if (fails) process.exit(1);
console.log('\nall passed');
