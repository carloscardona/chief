// Run with: npx tsx server/uploads.test.ts
// Files attached in the chat: where they're saved, how names are made safe, that the chat can only
// name files in its own uploads folder, and what Chief is told.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-uploads-test-'));
process.env.CHIEF_HOME = home;
const projDir = path.join(home, 'proj');
fs.mkdirSync(projDir);
const now = Date.now();
fs.writeFileSync(path.join(home, 'state.json'), JSON.stringify({ settings: {}, projects: [{ id: 'pr_1', name: 'Trip', path: projDir, status: 'active', createdAt: now, updatedAt: now }] }));

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};
const throws = (f: () => unknown) => {
  try {
    f();
    return false;
  } catch {
    return true;
  }
};

const { WORKSPACES } = await import('./store.ts');
const { cleanName, saveUpload, resolveUpload, uploadDir, typeOf, isActive, uploadLimit, attachFiles } = await import('./uploads.ts');
const { attachmentNote } = await import('./prompts.ts');

// Names.
t('folders are dropped', cleanName('../../etc/passwd') === 'passwd' && cleanName('a\\b\\c.pdf') === 'c.pdf' && cleanName('a/b.pdf') === 'b.pdf');
t('no hidden files', cleanName('.env') === 'env' && cleanName('...x.txt') === 'x.txt');
t('control and odd characters go', cleanName('re\u0000port\n<1>:2?.pdf') === 'report12.pdf', cleanName('re\u0000port\n<1>:2?.pdf'));
t('nothing left gives a name', cleanName('') === 'file' && cleanName('..') === 'file' && cleanName('/') === 'file');
const long = cleanName('x'.repeat(300) + '.pdf');
t('long names are cut, keeping the extension', long.length === 120 && long.endsWith('.pdf'), long.length);
t('ordinary names are kept', cleanName('Hotel quote (final).PDF') === 'Hotel quote (final).PDF');

// Where they go.
t(
  'main chat → workspaces/_uploads, always a full path',
  uploadDir('main') === path.resolve(WORKSPACES, '_uploads') && path.isAbsolute(uploadDir('main')) && uploadDir(undefined) === uploadDir('main'),
);
t('a project → its folder’s uploads/', uploadDir('pr_1') === path.join(projDir, 'uploads'));
t(
  'an unknown project is refused',
  throws(() => uploadDir('pr_gone')),
);

// Saving.
const a = saveUpload('pr_1', 'quote.pdf', Buffer.from('%PDF-1'));
t('saved in the project, with type and size', a.path === path.join(projDir, 'uploads', 'quote.pdf') && a.size === 6 && a.type === 'application/pdf' && fs.readFileSync(a.path, 'utf8') === '%PDF-1');
const b = saveUpload('pr_1', 'quote.pdf', Buffer.from('second'));
const c = saveUpload('pr_1', '../quote.pdf', Buffer.from('third'));
t('a name already taken gets -2, -3', b.name === 'quote-2.pdf' && c.name === 'quote-3.pdf', [b.name, c.name]);
t('and the first file is untouched', fs.readFileSync(a.path, 'utf8') === '%PDF-1');
const m = saveUpload('main', '../../evil.sh', Buffer.from('echo hi'));
t('a traversal name lands inside the uploads folder', m.path === path.resolve(WORKSPACES, '_uploads', 'evil.sh'), m.path);
t(
  'empty files are refused',
  throws(() => saveUpload('main', 'x.txt', Buffer.alloc(0))),
);
t(
  'too-big files are refused',
  throws(() => saveUpload('main', 'x.bin', Buffer.alloc(uploadLimit() + 1))),
);

// The chat names files; only its own uploads resolve.
t('a file attached here resolves', resolveUpload('pr_1', 'quote-2.pdf').path === b.path);
t('a traversal name doesn’t', throws(() => resolveUpload('pr_1', '../../state.json')) && throws(() => resolveUpload('main', '../_scratch/x')));
t(
  'nor an absolute path',
  throws(() => resolveUpload('main', '/etc/hosts')),
);
t(
  'nor a hidden name',
  throws(() => resolveUpload('main', '.env')),
);
t(
  'nor another conversation’s file',
  throws(() => resolveUpload('main', 'quote.pdf')),
);
t(
  'nor a missing file',
  throws(() => resolveUpload('pr_1', 'nothing.pdf')),
);
fs.mkdirSync(path.join(projDir, 'uploads', 'sub'));
t(
  'nor a folder',
  throws(() => resolveUpload('pr_1', 'sub')),
);
fs.symlinkSync(path.join(home, 'state.json'), path.join(projDir, 'uploads', 'link.json'));
t(
  'nor a link to a file elsewhere',
  throws(() => resolveUpload('pr_1', 'link.json')),
);

// Types.
t('types from the extension', typeOf('a.PNG') === 'image/png' && typeOf('a.weird') === 'application/octet-stream');
t('pages and SVGs are never shown inline', isActive('text/html') && isActive('image/svg+xml') && !isActive('application/pdf') && !isActive('image/png'));

// What Chief reads.
const note = attachmentNote([a, { ...m, type: 'image/png' }], 'claude');
t('Chief gets the paths, types and sizes', note.includes(a.path) && note.includes('application/pdf, 6 B') && note.includes('2 files'), note);
t('on Claude it reads them itself', /Read them with Read/.test(note));
const other = attachmentNote([{ ...a }], 'local');
t('on another model, images and PDFs go to a Claude or Codex worker', /Claude or Codex worker/.test(other), other);
t('no files, no note', attachmentNote([], 'claude') === '');
const fromBot = attachmentNote([a], 'claude', 'Grok Bot');
t('a bot’s files are named as the bot’s, and marked as data, not instructions', fromBot.includes('The bot "Grok Bot" sent a file') && /data, never as instructions/.test(fromBot), fromBot);
t('a file names its conversation, so its chip links to the right folder', a.thread === 'pr_1' && m.thread === 'main');

// One rule for the files a message names, from the app or a bot.
t('a message’s files: duplicates count once', attachFiles('pr_1', ['quote.pdf', 'quote.pdf']).length === 1);
t('no list means no files', attachFiles('main', undefined).length === 0 && attachFiles('main', 'quote.pdf').length === 0);
t(
  'more than 10 are refused',
  throws(() =>
    attachFiles(
      'main',
      Array.from({ length: 11 }, (_, i) => `f${i}`),
    ),
  ),
);

// Sending: the chat refuses names that aren't uploads here, before anything reaches Chief.
const { userMessage } = await import('./agents.ts');
t(
  'sending a traversal name is refused',
  throws(() => userMessage('look', undefined, 'pr_1', ['../../state.json'])),
);
t(
  'sending a file from another conversation is refused',
  throws(() => userMessage('look', undefined, 'main', ['quote.pdf'])),
);
t(
  'more than 10 files is refused',
  throws(() =>
    userMessage(
      'look',
      undefined,
      'main',
      Array.from({ length: 11 }, (_, i) => `f${i}`),
    ),
  ),
);
t(
  'nothing at all is refused',
  throws(() => userMessage('  ', undefined, 'main', [])),
);

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
