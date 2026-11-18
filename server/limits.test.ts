// Run with: npx tsx server/limits.test.ts
import { isLimitText, parseReset } from './limits.ts';

let fails = 0;
const ok = (label: string, cond: boolean, got?: unknown) => {
  if (!cond) fails++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${cond ? '' : `  — got ${JSON.stringify(got)}`}`);
};

// What Claude Code and Codex say when the subscription is used up
for (const t of [
  "You've hit your 5-hour limit · resets 12:30am (America/New_York)",
  "You've hit your weekly limit · resets Nov 20, 3pm",
  "You've hit your limit · resets 4pm",
  'Claude AI usage limit reached|1794288600',
  "You've reached your usage limit. Increase your limits to continue using codex.",
  "You've hit your usage limit. Upgrade to Pro, or try again at 3:05 PM.",
  "You're out of credits. Add credits to continue using Codex.",
  'stream error: usage_limit_reached',
  'Your workspace credit limit was reached',
])
  ok(`limit: ${t}`, isLimitText(t));

// Not usage limits: waiting or switching wouldn't fix these
for (const t of [
  'Context limit reached · /compact or /clear to continue',
  'Prompt is too long',
  'API Error: 529 overloaded',
  'Budget limit reached ($5.00)',
  'The agent process exited with code 1 before finishing.',
  'I checked the rate limits on the API docs and wrote them to notes.md',
])
  ok(`not a limit: ${t}`, !isLimitText(t));

// Reset times, against a fixed "now": Wed Nov 18 2026, 10:00pm local
const now = new Date(2026, 10, 18, 22, 0, 0).getTime();
const at = (t: number | undefined) => (t ? new Date(t) : null);
let d = at(parseReset("You've hit your 5-hour limit · resets 12:30am (America/New_York)", now));
ok('resets 12:30am is tomorrow 00:30', !!d && d.getDate() === 19 && d.getHours() === 0 && d.getMinutes() === 30, d);
d = at(parseReset("You've hit your limit · resets 11pm", now));
ok('resets 11pm is today 23:00', !!d && d.getDate() === 18 && d.getHours() === 23, d);
d = at(parseReset("You've hit your limit · resets 9pm", now));
ok('resets 9pm (past) is tomorrow', !!d && d.getDate() === 19 && d.getHours() === 21, d);
d = at(parseReset("You've hit your weekly limit · resets Nov 20, 3pm", now));
ok('resets Nov 20, 3pm', !!d && d.getMonth() === 10 && d.getDate() === 20 && d.getHours() === 15, d);
d = at(parseReset('Upgrade to Pro, or try again at 3:05 PM.', now));
ok('try again at 3:05 PM', !!d && d.getDate() === 19 && d.getHours() === 15 && d.getMinutes() === 5, d);
const inn = parseReset('Usage limit reached. Try again in 2 hours 15 minutes.', now);
ok('try again in 2 hours 15 minutes', inn === now + 2 * 3_600_000 + 15 * 60_000, inn);
const days = parseReset('try again in 3 days', now);
ok('try again in 3 days', days === now + 3 * 86_400_000, days);
ok('epoch after |', parseReset('Claude AI usage limit reached|1794288600', now) === 1794288600000);
ok('no time given', parseReset("You've reached your usage limit.", now) === undefined);

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
