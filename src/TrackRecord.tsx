import { Trash2 } from 'lucide-react';
import type { AppState, RealProvider } from '../shared/types';
import { PROVIDER_LABEL } from '../shared/models';
import { scorecard, WINDOW_DAYS } from '../shared/scorecard';
import { fmtUsd } from '../shared/spending';
import { api } from './store';
import { ReportCard } from './ReportCard';

/** How each model did on each kind of job: what Chief reads when it picks a model for a worker. */
export function TrackRecord({ app }: { app: AppState }) {
  const rows = scorecard(app.outcomes);
  return (
    <>
      <ReportCard app={app} />
      <h3>Track record</h3>
      <p className="hint">
        How each model did on each kind of job over the last {WINDOW_DAYS} days. Chief reads this when it picks a model for a new agent, so models that do a kind of job well get picked for it more.
        Every job gets a grade. Rate a finished agent’s result from its panel (👍 or 👎); Chief rates the reports it reviews too, but yours always count over its. A job nobody rated is graded by what
        happened to it: failed, sent back with a follow-up or redone by another job is bad; left alone for a day after it finished is good; stopped isn’t counted. Work that only moved to a model
        because another ran out of usage isn’t counted.
      </p>
      {rows.length ? (
        <div className="track-wrap">
          <table className="track">
            <thead>
              <tr>
                <th>Job</th>
                <th>Model</th>
                <th title="Agents of this kind on this model">Runs</th>
                <th title="Graded good / bad: a verdict if there is one, else what happened to the job">Good / bad</th>
                <th title="Turns that ended in an error">Failed</th>
                <th title="Average tool calls per agent">Steps</th>
                <th title="Average minutes working per agent">Min</th>
                <th title="Money spent per use (OpenRouter and Stav only)">Cost</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.kind}|${r.provider}|${r.model}`}>
                  <td>{r.kind}</td>
                  <td title={`${r.provider}:${r.model}`}>
                    <span className="track-prov">{PROVIDER_LABEL[r.provider as RealProvider] ?? r.provider}</span> {r.model}
                  </td>
                  <td>{r.runs}</td>
                  <td>
                    <span className="good">{r.good}</span> / <span className="bad">{r.bad}</span>
                    {r.pending > 0 && <small title="Finished less than a day ago, not graded yet"> +{r.pending}</small>}
                  </td>
                  <td className={r.failed ? 'bad' : ''}>{r.failed}</td>
                  <td>{r.avgSteps}</td>
                  <td>{r.avgMinutes}</td>
                  <td>{r.usd ? fmtUsd(r.usd) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="hint">Nothing yet. It fills in as agents finish their jobs.</p>
      )}
      {(app.outcomes?.length ?? 0) > 0 && (
        <button className="btn small" onClick={() => confirm('Forget the whole track record? Chief will start learning from scratch.') && api('POST', '/outcomes/reset')}>
          <Trash2 size={13} /> Reset track record
        </button>
      )}
    </>
  );
}
