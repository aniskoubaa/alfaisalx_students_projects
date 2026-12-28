/** Name, plan, what the plan says, rehearsal and saving. */
import { buildPayload, nameProblem, outOfDate } from '../../logic/routeDraft';
import { checkHeadline, plainFinding, plainPlanner } from '../../logic/routeWords';
import { useNow } from '../../logic/useNow';
import {
  discardPlan,
  newRoute,
  planRoute,
  rehearseRoute,
  saveRoute,
  useRouteStore,
} from '../../state/routes';
import type { Plan } from '../../state/routes';
import { UndoButton } from './DrawSteps';

const WORKING = {
  plan: 'Planning on the robot. This can take several minutes.',
  rehearse: 'Rehearsing with a simulated robot. Nothing moves.',
  save: 'Saving the route on the robot.',
  discard: 'Removing the plan.',
  use: 'Changing the current route.',
};

export function Busy() {
  const busy = useRouteStore((s) => s.busy);
  const now = useNow(1000);
  if (!busy) return null;
  return (
    <div className="busy">
      <p role="status">{WORKING[busy.job]}</p>
      <progress aria-label={WORKING[busy.job]} />
      <p className="muted">{Math.max(0, Math.round((now - busy.since) / 1000))} s so far.</p>
    </div>
  );
}

export function Outcome() {
  const message = useRouteStore((s) => s.message);
  if (!message) return null;
  return (
    <p
      className={message.tone === 'bad' ? 'failure' : 'done-note'}
      role={message.tone === 'bad' ? 'alert' : 'status'}
    >
      {message.text}
    </p>
  );
}

function Findings({ plan }: { plan: Plan }) {
  const { check, notes } = plan.answer;
  // Errors first. The robot sends at most 100.
  const findings = [...check.findings].sort(
    (a, b) => Number(a.level !== 'error') - Number(b.level !== 'error'),
  );
  return (
    <>
      <p className={check.ok ? (check.warnings ? 'tone-warn' : 'tone-ok') : 'tone-bad'}>
        <strong>{checkHeadline(check)}</strong>
      </p>
      {findings.length ? (
        <ul className="findings" aria-label="Findings of the route check">
          {findings.map((f, i) => (
            <li key={i} className={f.level === 'error' ? 'finding-error' : 'finding-warning'}>
              {plainFinding(f)}
            </li>
          ))}
        </ul>
      ) : null}
      {notes.length ? (
        <ul className="findings" aria-label="Notes of the planner">
          {notes.map((n, i) => (
            <li key={i} className="finding-warning">
              Note: {plainPlanner(n)}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function Rehearsal({ plan }: { plan: Plan }) {
  const r = plan.rehearsal;
  if (!r) return null;
  const total = r.passed + r.failed;
  return (
    <>
      <p className={r.ok ? 'tone-ok' : 'tone-bad'}>
        <strong>
          {r.ok
            ? `Rehearsal passed: ${r.passed} of ${total} scenarios.`
            : `Rehearsal failed: ${r.failed} of ${total} scenarios did not pass.`}
        </strong>
      </p>
      {r.short_route ? (
        <p className="muted">
          The first part of this route is very short, so some scenarios may not behave as on a
          longer route.
        </p>
      ) : null}
      {/* Scrolls on its own, so it must be reachable by keyboard. */}
      <div className="scroll" tabIndex={0} role="group" aria-label="Rehearsal results">
        <table className="scenarios">
          <thead>
            <tr>
              <th scope="col">Scenario</th>
              <th scope="col">Result</th>
            </tr>
          </thead>
          <tbody>
            {/* Failures first. */}
            {[...r.scenarios]
              .sort((a, b) => Number(a.ok) - Number(b.ok))
              .map((s) => (
                <tr key={s.name}>
                  <td>
                    {s.description || s.name}
                    {s.ok
                      ? null
                      : [s.reason, ...s.problems].filter(Boolean).map((p, i) => (
                          <span key={i} className="why">
                            {p}
                          </span>
                        ))}
                  </td>
                  <td className={s.ok ? 'tone-ok' : 'tone-bad'}>{s.ok ? 'Pass' : 'Fail'}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

const metres = (v: number) => `${v.toFixed(1)} m`;

export function PlanStep({ connected }: { connected: boolean }) {
  const draft = useRouteStore((s) => s.draft);
  const setName = useRouteStore((s) => s.setName);
  const plan = useRouteStore((s) => s.plan);
  const busy = useRouteStore((s) => s.busy !== null);
  const routes = useRouteStore((s) => s.routes);
  const savedName = useRouteStore((s) => s.savedName);

  const built = buildPayload(draft);
  const taken = routes?.routes.map((r) => r.name) ?? [];
  /* Just saved: the name is taken, but that needs no warning. */
  const justSaved = savedName !== null && draft.name === savedName;
  const nameTaken = justSaved || taken.includes(draft.name);
  const stale = !!plan && outOfDate(plan.snapshot, draft);
  const problems = built.ok ? [] : built.problems;
  if (nameTaken && !justSaved) problems.push(nameProblem(draft.name, taken) as string);

  const fresh = plan && !stale ? plan : null;
  const ok = !!fresh?.answer.check.ok;
  const rehearsed = fresh?.rehearsal ?? null;
  const planIsPrimary = !fresh && !justSaved;
  const planReady = built.ok && !nameTaken && connected && !busy;
  const can = connected && !busy;
  const out = draft.out.length;

  return (
    <>
      <h3>Name and plan</h3>
      <p className="muted">
        {out} {out === 1 ? 'point' : 'points'} to the pickup,{' '}
        {draft.back.length ? `${draft.back.length} on the way back` : 'the same way back'},{' '}
        {draft.lines.length} keepout lines, {draft.zones.length} slow zones.
      </p>
      <label className="field">
        Route name
        <input
          value={draft.name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          maxLength={48}
        />
      </label>
      {problems.length ? (
        <ul className="problems" aria-label="Before planning">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      {!connected ? <p>Not connected to the robot, so nothing can be planned or saved.</p> : null}
      {stale ? (
        <p className="stale" role="status">
          <strong>The plan is out of date.</strong> The route was changed after planning. Plan again
          before saving.
        </p>
      ) : null}

      <div className="actions">
        <button
          type="button"
          className={planIsPrimary ? 'btn primary' : 'btn'}
          disabled={!planReady}
          onClick={() => void planRoute()}
        >
          {plan ? 'Plan again' : 'Plan route'}
        </button>
        <UndoButton />
      </div>

      <Busy />
      <Outcome />

      {plan ? (
        <section className="result" aria-label={`Plan of the route ${plan.name}`}>
          <h3>Plan of {plan.name}</h3>
          {/* Nothing about an earlier drawing is shown as if it were about this one. */}
          {stale ? (
            <p className="muted">Its results are hidden because the route has changed.</p>
          ) : (
            <>
              <p>
                Way out {metres(plan.answer.length_m.outbound)}, way back{' '}
                {metres(plan.answer.length_m.inbound)}.
              </p>
              <Findings plan={plan} />
              <Rehearsal plan={plan} />
            </>
          )}
          <div className="actions">
            {ok && !rehearsed ? (
              <button
                type="button"
                className="btn primary"
                disabled={!can}
                onClick={() => void rehearseRoute()}
              >
                Rehearse
              </button>
            ) : null}
            <button
              type="button"
              className={rehearsed?.ok && ok ? 'btn primary' : 'btn'}
              disabled={!can || !ok}
              onClick={() => void saveRoute()}
            >
              Save route
            </button>
            <button
              type="button"
              className="btn"
              disabled={!can}
              onClick={() => void discardPlan()}
            >
              Discard plan
            </button>
          </div>
        </section>
      ) : null}
      {savedName ? (
        <div className="actions">
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={() => void newRoute()}
          >
            Start a new route
          </button>
        </div>
      ) : null}
    </>
  );
}
