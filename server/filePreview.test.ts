// Run with: npm test (or npx tsx server/filePreview.test.ts)
// Which files open in Chief's own preview (shared/preview.ts): Markdown formatted, text as it is,
// anything else in the browser as before; a long file is cut with a note.
import { previewKind, previewText } from '../shared/preview.ts';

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

if (fails) process.exit(1);
console.log('\nall passed');
