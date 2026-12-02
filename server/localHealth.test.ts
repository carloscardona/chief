// Run with: npx tsx server/localHealth.test.ts
// Settings › AI accounts tells apart "LM Studio isn't on this Mac" (it offers to get it) from "LM Studio
// is here but has no models yet" (it says to download one). A fake `lms` stands in for LM Studio.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-localhealth-test-'));
process.env.HOME = home;
process.env.CHIEF_HOME = path.join(home, '.chief');
const { localHealth } = await import('./providers.ts');

// Nothing listens on this port, so there's no local server.
const base = 'http://127.0.0.1:9/v1';
const lms = path.join(home, '.lmstudio', 'bin', 'lms');

let h = await localHealth(base);
t('without LM Studio: not installed', !h.installed && !h.loggedIn, h);

fs.mkdirSync(path.dirname(lms), { recursive: true });
fs.writeFileSync(lms, '#!/bin/sh\necho "[]"\n', { mode: 0o755 });
h = await localHealth(base);
t('LM Studio with no models: installed, not ready', h.installed && !h.loggedIn, h);
t('…and says to download a model', /no models yet/i.test(h.detail), h.detail);

fs.writeFileSync(lms, '#!/bin/sh\necho \'[{"type":"llm","modelKey":"qwen3-4b","path":"q/qwen3-4b"}]\'\n', { mode: 0o755 });
h = await localHealth(base);
t('LM Studio with a model and its server off: ready', h.installed && h.loggedIn, h);

fs.rmSync(home, { recursive: true, force: true });
if (fails) process.exit(1);
