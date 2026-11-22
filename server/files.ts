// Getting files off the Mac: what agents produced, and uploads. A file opens only if it sits, after
// following links, inside a project folder or Chief's workspaces, and isn't a key, password or
// token file. Pages and SVGs are only ever downloaded, so nothing runs on Chief's own address.
// Also the raw-upload reader shared by the app's and the bots' upload routes.
import fs from 'node:fs';
import path from 'node:path';
import type express from 'express';
import { WORKSPACES, state } from './store.ts';
import { isSecretPath } from './policy.ts';
import { findFiles } from './filesearch.ts';
import { MAX_UPLOAD_BYTES, isActive, overLimit, tooBig, typeOf, uploadLimit } from './uploads.ts';

const real = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};
const inside = (file: string, root: string) => {
  const rel = path.relative(root, file);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/** Folders whose files may be downloaded: every project's, and the workspaces (errands, uploads). */
function roots(): string[] {
  return [WORKSPACES, ...state.projects.map((p) => p.path)].flatMap((r) => {
    const x = real(path.resolve(r));
    return x ? [x] : [];
  });
}

/** A file that may be downloaded, by its path (absolute, or ~/…). Throws if it may not. */
export function resolveDownload(raw: unknown): { path: string; name: string; size: number; type: string } {
  const given = String(raw ?? '').replace(/^~(?=\/)/, process.env.HOME ?? '~');
  const no = () => new Error('That file isn’t available.');
  if (!given || !path.isAbsolute(given)) throw no();
  const file = real(given);
  if (!file) throw no();
  const root = roots().find((r) => inside(file, r));
  if (!root || isSecretPath(file, root) || isSecretPath(given, root)) throw no();
  const st = fs.statSync(file);
  if (!st.isFile()) throw no();
  return { path: file, name: path.basename(file), size: st.size, type: typeOf(file) };
}

/** Send a file with the safe headers: inline unless asked to save, never inline for active types. */
export function sendSafe(res: express.Response, f: { path: string; name: string; type: string }, download = false) {
  const active = isActive(f.type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', active ? 'application/octet-stream' : f.type);
  res.setHeader('Content-Disposition', `${active || download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  // Chief's own folder (~/.chief) starts with a dot, which sendFile refuses by default.
  res.sendFile(f.path, { dotfiles: 'allow' });
}

/** A project's newest files (not dependencies, build output or secrets), for its Files list. */
export function recentFiles(projectId: string, max = 50) {
  const p = state.projects.find((x) => x.id === projectId);
  if (!p) throw new Error('No such project.');
  const dir = path.resolve(p.path);
  let found: string[];
  try {
    found = findFiles('**/*', dir, dir).files;
  } catch {
    return { files: [] };
  }
  return {
    files: found.slice(0, max).flatMap((f) => {
      try {
        const st = fs.statSync(f);
        return [{ path: f, rel: path.relative(dir, f), size: st.size, at: st.mtimeMs }];
      } catch {
        return [];
      }
    }),
  };
}

/** Read an upload's raw bytes, refusing one over the size setting before reading it. */
export function readUpload(req: express.Request, res: express.Response, next: express.NextFunction) {
  // JSON was already read by the app's JSON parser; an upload is the file's own bytes.
  if (req.is('application/json')) return void res.status(415).json({ error: 'Send the file’s bytes as the body (Content-Type: application/octet-stream).' });
  if (tooBig(req.headers['content-length'])) return void res.status(413).set('Connection', 'close').json({ error: overLimit() });
  let size = 0;
  const chunks: Buffer[] = [];
  let done = false;
  const limit = Math.min(uploadLimit(), MAX_UPLOAD_BYTES);
  req.on('data', (c: Buffer) => {
    if (done) return;
    size += c.length;
    if (size > limit) {
      done = true;
      chunks.length = 0;
      res.status(413).set('Connection', 'close').json({ error: overLimit() });
      return;
    }
    chunks.push(c);
  });
  req.on('end', () => {
    if (done) return;
    done = true;
    req.body = Buffer.concat(chunks);
    next();
  });
  req.on('error', () => {
    if (done) return;
    done = true;
    res.status(400).json({ error: 'The upload didn’t come through. Try again.' });
  });
}
