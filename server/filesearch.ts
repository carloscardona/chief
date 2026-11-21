// Read-only file search for Chief itself. On Claude it has Claude Code's Glob and Grep; on a local
// model, a coding plan or OpenRouter, Claude Code runs slimmed down (--bare) and offers only Read.
// Chief has no shell, on purpose (it runs without the approval checks agents have), so it searches
// with these instead. Key, password and token files are skipped, as Claude Code's own deny rules
// skip them for Read.
import fs from 'node:fs';
import path from 'node:path';
import { isSecretPath } from './policy.ts';

const SKIP_DIRS = ['**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**', '**/.next/**', '**/.venv/**', '**/__pycache__/**', '**/Library/**'];
const MAX_SCANNED = 20_000;
const MAX_FILE_BYTES = 1_000_000;

function rootOf(folder: string | undefined, fallback: string): string {
  const root = path.resolve(fallback, String(folder ?? '').replace(/^~(?=$|\/)/, process.env.HOME ?? '~') || '.');
  let st: fs.Stats;
  try {
    st = fs.statSync(root);
  } catch {
    throw new Error(`No folder at ${root}.`);
  }
  if (!st.isDirectory()) throw new Error(`${root} is a file, not a folder. Read it with Read.`);
  if (isSecretPath(root, fallback)) throw new Error(`${root} holds keys or passwords; it isn't searched.`);
  if (root === '/' || root === process.env.HOME) throw new Error('That folder is too big to search. Pick a project folder or a folder inside it.');
  return root;
}

function* files(root: string, pattern: string): Generator<string> {
  let n = 0;
  for (const rel of fs.globSync(pattern, { cwd: root, exclude: (p: string) => SKIP_DIRS.some((g) => path.matchesGlob(p, g.replace(/^\*\*\//, '')) || path.matchesGlob(p, g)) })) {
    if (++n > MAX_SCANNED) return;
    const abs = path.join(root, String(rel));
    if (isSecretPath(abs, root)) continue;
    try {
      if (fs.statSync(abs).isFile()) yield abs;
    } catch {
      /* gone, or unreadable */
    }
  }
}

/** Files whose path matches a glob, newest first. */
export function findFiles(pattern: string, folder: string | undefined, fallback: string) {
  const root = rootOf(folder, fallback);
  const pat = String(pattern || '**/*').trim();
  const found = [...files(root, pat)]
    .map((f) => ({ f, t: fs.statSync(f).mtimeMs }))
    .sort((a, b) => b.t - a.t)
    .map((x) => x.f);
  return { folder: root, count: found.length, files: found.slice(0, 200), more: found.length > 200 ? `${found.length - 200} more; narrow the pattern` : undefined };
}

/** Lines matching a regular expression (or plain text, if it isn't one), as "file:line: text". */
export function searchFiles(query: string, folder: string | undefined, fallback: string, glob?: string, ignoreCase = true) {
  const root = rootOf(folder, fallback);
  const q = String(query ?? '');
  if (!q) throw new Error('Say what to look for.');
  let re: RegExp;
  try {
    re = new RegExp(q, ignoreCase ? 'i' : '');
  } catch {
    re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), ignoreCase ? 'i' : '');
  }
  const hits: string[] = [];
  let filesWithHits = 0;
  for (const f of files(root, String(glob || '**/*'))) {
    let text: string;
    try {
      if (fs.statSync(f).size > MAX_FILE_BYTES) continue;
      const buf = fs.readFileSync(f);
      if (buf.subarray(0, 8000).includes(0)) continue; // binary
      text = buf.toString('utf8');
    } catch {
      continue;
    }
    let any = false;
    const lines = text.split('\n');
    for (let i = 0; i < lines.length && hits.length < 150; i++) {
      if (re.test(lines[i])) {
        any = true;
        hits.push(`${path.relative(root, f)}:${i + 1}: ${lines[i].trim().slice(0, 240)}`);
      }
    }
    if (any) filesWithHits++;
    if (hits.length >= 150) break;
  }
  return { folder: root, files: filesWithHits, matches: hits, more: hits.length >= 150 ? 'Stopped at 150 matches; narrow the search' : undefined };
}
