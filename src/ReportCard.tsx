import type { AppState } from '../shared/types';
import { fmtRate, fmtTokens, monthName, monthStart, reportCard, type MonthStats } from '../shared/grades';
import { fmtUsd } from '../shared/spending';

/** Better, worse or the same, for a number where `higher` is better. */
function Change({ from, to, higher, fmt }: { from?: number; to?: number; higher: boolean; fmt: (n?: number) => string }) {
  const moved = from != null && to != null && from !== to;
  const better = moved && to! > from! === higher;
  return (
    <>
      <span className="muted">{fmt(from)}</span> → <span className={moved ? (better ? 'good' : 'bad') : ''}>{fmt(to)}</span>
    </>
  );
}

/** This month against last, per kind of job: is Chief getting better (more jobs good) and cheaper? */
export function ReportCard({ app }: { app: AppState }) {
  const now = Date.now();
  const rows = reportCard(app.outcomes, now, now);
  if (!rows.length) return null;
  const usd = (s: MonthStats) => (s.jobs ? s.usd : undefined);
  const anyUsd = rows.some((r) => r.now.usd || r.before.usd);
  return (
    <>
      <h3>Report card</h3>
      <p className="hint">
        {monthName(monthStart(now, 1))} → {monthName(now)} so far, per kind of job: the share graded good, and what a job cost. Green is better. A job counts in the month it started; this month’s
        newest jobs aren’t graded until a day after they finish.
      </p>
      <div className="track-wrap">
        <table className="track">
          <thead>
            <tr>
              <th>Job</th>
              <th title="Jobs graded good, of those graded">Good</th>
              <th title="Jobs started">Jobs</th>
              <th title="Average tokens per job, every provider">Tokens / job</th>
              {anyUsd && <th title="Average money per job (OpenRouter, Stav)">Cost / job</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.kind}>
                <td>{r.kind}</td>
                <td>
                  <Change from={r.before.rate} to={r.now.rate} higher fmt={fmtRate} />
                </td>
                <td>
                  {r.before.jobs} → {r.now.jobs}
                </td>
                <td>
                  <Change from={r.before.tokens} to={r.now.tokens} higher={false} fmt={fmtTokens} />
                </td>
                {anyUsd && (
                  <td>
                    <Change from={usd(r.before)} to={usd(r.now)} higher={false} fmt={(n) => (n == null ? '–' : fmtUsd(n))} />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
