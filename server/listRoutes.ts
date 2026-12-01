// The app's routes for the watch list and skills, mounted at /api behind the app's access rules.
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { state } from './store.ts';
import { checkWatch, deleteWatch, updateWatch } from './watches.ts';
import { deleteGoal, readGoal, updateGoal } from './goals.ts';
import { decidePlan } from './goalPlans.ts';
import { gatherFromPlaybook } from './playbookSkills.ts';
import { SKILLS_DIR, addSkill, dismissReview, gatherFromGithub, gatherFromMac, gatherUpload, macSkills, removeSkill, setScope, startReview } from './skills.ts';

const json = (fn: (req: express.Request) => unknown) => async (req: express.Request, res: express.Response) => {
  try {
    res.json((await fn(req)) ?? { ok: true });
  } catch (e: any) {
    res.status(400).json({ error: e?.message ?? String(e) });
  }
};

// ---------------------------------------------------------------- watches

export const watchRouter = express.Router({ caseSensitive: true });

watchRouter.post(
  '/watches/:id',
  json(async (req) => {
    const w = state.watches.find((w) => w.id === req.params.id);
    if (!w) throw new Error('No such watch');
    const b = req.body ?? {};
    if (b.action === 'check') return { result: await checkWatch(w) };
    if (b.action === 'pause' || b.action === 'resume') updateWatch(w, { status: b.action === 'pause' ? 'paused' : 'active' });
    else throw new Error('action must be check, pause or resume');
  }),
);

watchRouter.delete(
  '/watches/:id',
  json((req) => deleteWatch(req.params.id)),
);

// ---------------------------------------------------------------- skills

export const skillRouter = express.Router({ caseSensitive: true });

skillRouter.get(
  '/skills/mac',
  json(() => macSkills()),
);

// A skill to look over: from this Mac, GitHub, an uploaded SKILL.md or a playbook. Nothing is added yet.
skillRouter.post(
  '/skills/review',
  json(async (req) => {
    const b = req.body ?? {};
    const g =
      b.from === 'mac'
        ? gatherFromMac(String(b.dir ?? ''))
        : b.from === 'github'
          ? await gatherFromGithub(String(b.url ?? ''))
          : b.from === 'upload'
            ? gatherUpload(String(b.text ?? ''), String(b.name ?? 'upload'))
            : b.from === 'playbook'
              ? gatherFromPlaybook(String(b.slug ?? ''))
              : null;
    if (!g) throw new Error('from must be mac, github, upload or playbook');
    return startReview(g);
  }),
);

skillRouter.post(
  '/skills/review/:id/add',
  json((req) => addSkill(req.params.id, req.body?.scope)),
);

skillRouter.delete(
  '/skills/review/:id',
  json((req) => dismissReview(req.params.id)),
);

skillRouter.post(
  '/skills/:slug/scope',
  json((req) => setScope(req.params.slug, req.body?.scope)),
);

skillRouter.delete(
  '/skills/:slug',
  json((req) => removeSkill(req.params.slug)),
);

skillRouter.get('/skills/:slug/text', (req, res) => {
  const s = state.skills.find((x) => x.slug === req.params.slug);
  if (!s) return void res.status(404).json({ error: 'No such skill.' });
  try {
    res.type('text/plain').send(fs.readFileSync(path.join(SKILLS_DIR, s.slug, 'SKILL.md'), 'utf8'));
  } catch {
    res.status(404).json({ error: 'Its SKILL.md is missing.' });
  }
});

// ---------------------------------------------------------------- goals

// The only way a goal's weekly plan is approved: the user, in the app. No tool can do this.
export const goalRouter = express.Router({ caseSensitive: true });

const needGoal = (id: string) => {
  const g = state.goals.find((g) => g.id === id);
  if (!g) throw new Error('No such goal');
  return g;
};

goalRouter.post(
  '/goals/:id',
  json(async (req) => {
    const g = needGoal(req.params.id);
    const action = req.body?.action;
    if (action === 'approve-plan' || action === 'decline-plan') decidePlan(g, action === 'approve-plan');
    else if (action === 'read-now') return { result: await readGoal(g) };
    else if (action === 'pause' || action === 'resume' || action === 'stop') updateGoal(g, { status: action === 'pause' ? 'paused' : action === 'stop' ? 'stopped' : 'active' });
    else throw new Error('action must be approve-plan, decline-plan, read-now, pause, resume or stop');
    return undefined;
  }),
);

goalRouter.delete(
  '/goals/:id',
  json((req) => {
    needGoal(req.params.id);
    deleteGoal(req.params.id);
    return undefined;
  }),
);
