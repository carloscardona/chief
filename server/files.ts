// Getting files off the Mac: what agents produced, and uploads. A file opens only if it sits, after
// following links, inside a project folder or Chief's workspaces, and isn't a key, password or
// token file. Pages and SVGs are only ever downloaded, so nothing runs on Chief's own address.
// Also the raw-upload reader shared by the app's and the bots' upload routes, and the file routes.
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { WORKSPACES, state } from './store.ts';
import { isSecretPath } from './policy.ts';
import { findFiles } from './filesearch.ts';
import { cleanUploads, isActive, overLimit, resolveUpload, saveUpload, typeOf, uploadLimit, uploadsUsage } from './uploads.ts';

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

/** Read an upload's raw bytes. express.raw refuses one whose stated size is over the setting
 *  before reading it, and stops one that turns out bigger. */
export function readUpload(req: express.Request, res: express.Response, next: express.NextFunction) {
  // JSON was already read by the app's JSON parser; an upload is the file's own bytes.
  if (req.is('application/json')) return void res.status(415).json({ error: 'Send the file’s bytes as the body (Content-Type: application/octet-stream).' });
  express.raw({ type: () => true, limit: uploadLimit() })(req, res, (err?: any) => {
    if (!err) return next();
    res
      .status(err.status === 413 ? 413 : 400)
      .set('Connection', 'close')
      .json({ error: err.status === 413 ? overLimit() : 'The upload didn’t come through. Try again.' });
  });
}

const json = (fn: (req: express.Request) => unknown) => (req: express.Request, res: express.Response) => {
  try {
    res.json(fn(req) ?? { ok: true });
  } catch (e: any) {
    res.status(400).json({ error: e?.message ?? String(e) });
  }
};

/** Every file route, mounted at /api behind the app's access rules. */
export const filesRouter = express.Router();
// Attached in the chat: saved first (one request each, raw bytes), then named in /api/chat.
filesRouter.post(
  '/uploads',
  readUpload,
  json((req) => {
    if (!Buffer.isBuffer(req.body)) throw new Error('No file came through.');
    return saveUpload(req.query.thread ? String(req.query.thread) : undefined, req.query.name, req.body);
  }),
);
filesRouter.get('/uploads/:thread/:name', (req, res) => {
  try {
    sendSafe(res, resolveUpload(req.params.thread, req.params.name), req.query.download === '1');
  } catch {
    res.status(404).end();
  }
});
// What agents produced (anything in a project folder or the workspaces), to open or save.
filesRouter.get('/files', (req, res) => {
  try {
    sendSafe(res, resolveDownload(req.query.path), req.query.download === '1');
  } catch (e: any) {
    res.status(404).json({ error: e?.message ?? 'That file isn’t available.' });
  }
});
filesRouter.get(
  '/projects/:id/files',
  json((req) => recentFiles(req.params.id)),
);
// Settings › Safety › Files: how much the uploads take, and deleting old ones now.
filesRouter.get(
  '/uploads-usage',
  json(() => uploadsUsage()),
);
filesRouter.post(
  '/uploads/clean',
  json((req) => {
    const days = Number(req.body?.days);
    if (!Number.isFinite(days) || days < 1) throw new Error('Say how many days of uploads to keep (1 or more).');
    return cleanUploads(Math.round(days));
  }),
);
