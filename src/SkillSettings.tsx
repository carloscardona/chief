import { useEffect, useState } from 'react';
import { BookOpen, FileCode, Github, Laptop, ShieldAlert, ShieldCheck, Upload } from 'lucide-react';
import type { AppState, Project, SkillInfo, SkillReview, SkillScope } from '../shared/types';
import { fmtSize } from '../shared/format';
import { Seg } from './bits';
import { api } from './store';
import type { PlaybookSkill } from '../shared/playbookSkill';
import { PlaybookPicker, reviewPlaybook, usePlaybookSkills } from './PlaybookSkills';

type MacSkill = { dir: string; name: string; description: string; from: string; added: boolean };

/** Settings › Skills: skills agents may use, each looked over by the user before it's added. */
export function SkillSettings({ app }: { app: AppState }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    setNote('');
    try {
      await fn();
    } catch (e: any) {
      setNote(e.message);
    } finally {
      setBusy('');
    }
  };
  const reviews = app.skillReviews ?? [];
  const skills = app.skills ?? [];
  const playbooks = usePlaybookSkills(app);
  return (
    <div className="skills">
      <h3>Skills</h3>
      <p className="hint">
        A skill is a set of instructions (a SKILL.md, sometimes with helper files) for a kind of work. Agents on any model read one when a job fits. Chief never adds a skill by itself: you see
        everything in it first, and choose which agents get it. Agents use only the skills listed here.
      </p>
      {reviews.map((r) => (
        <ReviewCard key={r.id} r={r} projects={app.projects} playbooks={playbooks} busy={busy} act={act} />
      ))}
      {skills.length > 0 && (
        <ul className="sk-list">
          {skills.map((s) => (
            <SkillRow key={s.slug} s={s} projects={app.projects} playbooks={playbooks} waiting={reviews.some((r) => r.replaces === s.slug)} busy={busy} act={act} />
          ))}
        </ul>
      )}
      {note && <p className="hint sk-error">{note}</p>}
      <AddSkill busy={busy} act={act} playbooks={playbooks} />
    </div>
  );
}

type Act = (label: string, fn: () => Promise<unknown>) => Promise<void>;

function ReviewCard({ r, projects, playbooks, busy, act }: { r: SkillReview; projects: Project[]; playbooks: PlaybookSkill[]; busy: string; act: Act }) {
  const [scope, setScope] = useState<SkillScope>('all');
  const concerns = r.safety?.concerns ?? [];
  return (
    <div className="sk-review">
      <div className="sk-review-head">
        <b>{r.name}</b>
        <small className="muted">
          {r.replaces ? 'Update · ' : 'New · '}
          {from(r.source, r.origin, playbooks)} · {r.files.length} file{r.files.length === 1 ? '' : 's'}, {fmtSize(r.bytes)}
        </small>
      </div>
      {r.why && <p className="sk-why">Chief suggested it: {r.why}</p>}
      <p className="sk-desc">{r.description}</p>
      <div className={`sk-safety ${concerns.length ? 'warn' : r.safety?.problem ? 'unknown' : 'ok'}`}>
        {concerns.length ? <ShieldAlert size={14} /> : <ShieldCheck size={14} />}
        <div>
          {r.safety?.summary && <p>{r.safety.summary}</p>}
          {concerns.length > 0 ? (
            <>
              <p>Things to look at before adding it:</p>
              <ul>
                {concerns.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
              {r.safety?.problem && <p className="muted">{r.safety.problem}</p>}
            </>
          ) : r.safety?.problem ? (
            <p>{r.safety.problem}</p>
          ) : (
            <p>
              Nothing that needs care was found{r.safety?.by ? ` (read by ${r.safety.by === 'local' ? 'the local model' : r.safety.by === 'claude' ? 'Claude Haiku' : 'Codex'})` : ''}. Still worth a
              look.
            </p>
          )}
        </div>
      </div>
      <details className="sk-files">
        <summary>Files</summary>
        <ul>
          {r.files.map((f) => (
            <li key={f.path}>
              <FileCode size={12} /> {f.path} <small className="muted">{fmtSize(f.bytes)}</small>
              {f.runnable && <small className="sk-runs">can run commands</small>}
            </li>
          ))}
        </ul>
        {r.leftOut && <p className="muted sk-left-out">Left out (hidden, not part of the skill): {r.leftOut.join(', ')}</p>}
      </details>
      <details className="sk-text">
        <summary>Read SKILL.md</summary>
        <pre>{r.text}</pre>
      </details>
      {!r.replaces && <ScopePicker scope={scope} projects={projects} onChange={setScope} />}
      <div className="sk-actions">
        <button className="btn small primary" disabled={!!busy} onClick={() => act('add', () => api('POST', `/skills/review/${r.id}/add`, { scope }))}>
          {r.replaces ? 'Update skill' : 'Add skill'}
        </button>
        <button className="btn ghost small" disabled={!!busy} onClick={() => act('discard', () => api('DELETE', `/skills/review/${r.id}`))}>
          Discard
        </button>
      </div>
    </div>
  );
}

function SkillRow({ s, projects, playbooks, waiting, busy, act }: { s: SkillInfo; projects: Project[]; playbooks: PlaybookSkill[]; waiting: boolean; busy: string; act: Act }) {
  const pb = s.source === 'playbook' ? playbooks.find((p) => p.skill === s.slug) : undefined;
  const [text, setText] = useState<string | null>(null);
  const view = async () => {
    if (text !== null) return setText(null);
    const res = await fetch(`/api/skills/${s.slug}/text`);
    setText(res.ok ? await res.text() : 'Its SKILL.md couldn’t be read.');
  };
  return (
    <li className={s.scope === 'off' ? 'off' : ''}>
      <div className="sk-row-head">
        <b>{s.name}</b>
        <small className="muted">{from(s.source, s.origin, playbooks)}</small>
      </div>
      <p className="sk-desc">{s.description}</p>
      {pb?.changed && (
        <div className="sk-changed">
          <span className="grow">The playbook changed since. Agents still get the version you added{waiting ? '; the update is waiting above.' : '.'}</span>
          {!waiting && (
            <button className="btn small" disabled={!!busy} onClick={() => act('review', () => reviewPlaybook(pb.slug))}>
              Look at the update
            </button>
          )}
        </div>
      )}
      <ScopePicker scope={s.scope} projects={projects} onChange={(scope) => act('scope', () => api('POST', `/skills/${s.slug}/scope`, { scope }))} />
      <div className="sk-actions">
        <button className="btn ghost small" onClick={view}>
          {text === null ? 'View' : 'Hide'}
        </button>
        <button className="btn ghost small" disabled={!!busy} onClick={() => confirm(`Remove “${s.name}”? Agents stop using it.`) && act('remove', () => api('DELETE', `/skills/${s.slug}`))}>
          Remove
        </button>
      </div>
      {text !== null && <pre className="sk-pre">{text}</pre>}
    </li>
  );
}

function ScopePicker({ scope, projects, onChange }: { scope: SkillScope; projects: Project[]; onChange: (s: SkillScope) => void }) {
  const kind = typeof scope === 'object' ? 'projects' : scope;
  const chosen = typeof scope === 'object' ? scope.projects : [];
  const open = projects.filter((p) => p.status !== 'done');
  return (
    <div className="sk-scope">
      <Seg
        value={kind}
        onChange={(v) => onChange(v === 'projects' ? { projects: chosen.length ? chosen : open.slice(0, 1).map((p) => p.id) } : (v as 'all' | 'off'))}
        options={[['all', 'All agents'], ...(open.length ? ([['projects', 'Some projects']] as [string, string][]) : []), ['off', 'Off']]}
      />
      {kind === 'projects' && (
        <div className="sk-projects">
          {open.map((p) => (
            <label key={p.id}>
              <input
                type="checkbox"
                checked={chosen.includes(p.id)}
                onChange={(e) => {
                  const next = e.target.checked ? [...chosen, p.id] : chosen.filter((x) => x !== p.id);
                  if (next.length) onChange({ projects: next });
                }}
              />
              {p.name}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function AddSkill({ busy, act, playbooks }: { busy: string; act: Act; playbooks: PlaybookSkill[] }) {
  const [how, setHow] = useState<'' | 'mac' | 'github' | 'playbook'>('');
  const [mac, setMac] = useState<MacSkill[] | null>(null);
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (how !== 'mac' || mac) return;
    fetch('/api/skills/mac')
      .then((r) => r.json())
      .then((list) => setMac(Array.isArray(list) ? list : []))
      .catch(() => setMac([]));
  }, [how, mac]);
  const review = (body: object) =>
    act('review', () => api('POST', '/skills/review', body)).then(() => {
      setMac(null);
      if ('slug' in body) setHow('');
    });
  const upload = (file?: File) => {
    if (!file) return;
    file.text().then((text) => review({ from: 'upload', text, name: file.name }));
  };
  return (
    <div className="sk-add">
      <h4>Add a skill</h4>
      <div className="sk-add-ways">
        <button className={`btn small ${how === 'mac' ? 'primary' : 'ghost'}`} onClick={() => setHow(how === 'mac' ? '' : 'mac')}>
          <Laptop size={13} /> From this Mac
        </button>
        <button className={`btn small ${how === 'github' ? 'primary' : 'ghost'}`} onClick={() => setHow(how === 'github' ? '' : 'github')}>
          <Github size={13} /> From GitHub
        </button>
        <button className={`btn small ${how === 'playbook' ? 'primary' : 'ghost'}`} onClick={() => setHow(how === 'playbook' ? '' : 'playbook')}>
          <BookOpen size={13} /> From a playbook
        </button>
        <label className="btn small ghost">
          <Upload size={13} /> Upload a SKILL.md
          <input type="file" accept=".md,text/markdown,text/plain" hidden onChange={(e) => upload(e.target.files?.[0])} />
        </label>
      </div>
      {busy === 'review' && <p className="hint">Reading it and checking what it does…</p>}
      {how === 'github' && (
        <div className="sk-github">
          <input type="url" placeholder="https://github.com/owner/repo/tree/main/skills/my-skill" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button className="btn small" disabled={!url.trim() || !!busy} onClick={() => review({ from: 'github', url })}>
            Look it over
          </button>
        </div>
      )}
      {how === 'playbook' && <PlaybookPicker list={playbooks} busy={busy} review={(slug) => review({ from: 'playbook', slug })} />}
      {how === 'mac' && (
        <ul className="sk-mac">
          {mac === null && <li className="muted">Looking…</li>}
          {mac?.length === 0 && <li className="muted">Claude Code and Codex have no skills on this Mac yet: none of your own, from your Claude account, or from Claude plugins.</li>}
          {mac?.map((m) => (
            <li key={m.dir}>
              <div className="grow">
                <b>{m.name}</b> <small className="muted">{m.from}</small>
                <small className="sk-desc">{m.description}</small>
              </div>
              <button className="btn ghost small" disabled={!!busy} onClick={() => review({ from: 'mac', dir: m.dir })}>
                {m.added ? 'Look again' : 'Look it over'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const from = (source: SkillInfo['source'], origin: string, playbooks: PlaybookSkill[]) =>
  source === 'playbook'
    ? `from the playbook “${playbooks.find((p) => `playbook:${p.slug}` === origin)?.name ?? origin.replace(/^playbook:/, '')}”`
    : source === 'mac'
      ? `from ${origin.includes('/.codex/') ? 'Codex' : 'Claude Code'} on this Mac`
      : source === 'github'
        ? origin.replace(/^https:\/\/github\.com\//, 'GitHub: ')
        : 'uploaded';
