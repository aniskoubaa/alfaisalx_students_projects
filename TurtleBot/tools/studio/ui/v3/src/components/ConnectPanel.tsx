import { CircleCheck, CircleDashed, CircleHelp, CircleX, LoaderCircle } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { FormEvent } from 'react';
import { routeWords } from '../../../src/lib/connView';
import { fmtClock } from '../../../src/lib/format';
import { STEP_WORDS, connectionReport } from '../logic/connection';
import type { StepState } from '../logic/connection';
import { isLive } from '../logic/robot';
import { useNow } from '../logic/useNow';
import {
  connect,
  findRobot,
  searchNetwork,
  setupKeyLogin,
  startPractice,
  stopReconnecting,
} from '../state/actions';
import { askDisconnect } from '../state/disconnect';
import { usePrefs } from '../state/prefs';
import { retryEventStream } from '../state/runtime';
import { useStore } from '../state/store';

const ICONS: Record<StepState, LucideIcon> = {
  done: CircleCheck,
  working: LoaderCircle,
  failed: CircleX,
  waiting: CircleDashed,
  unknown: CircleHelp,
};

export function ConnectPanel() {
  const s = useStore();
  const now = useNow(500);
  const host = usePrefs((p) => p.hostBox);
  const setHost = (hostBox: string) => usePrefs.setState({ hostBox });
  const report = connectionReport({ ...s, live: isLive(s, now) });
  const studio = s.sse.state === 'open' && !s.refused;
  const state = studio ? s.conn?.state : undefined;
  const underWay = state === 'discovering' || state === 'connecting';
  const keyNeeded = report.failure?.kind === 'key_not_set_up';
  const blocked = !studio || s.busy;
  const found = s.candidates.find((c) => c.host === s.conn?.host && c.reachable);
  const noPractice = usePrefs((p) => p.settings.practice_unavailable);
  // Not while a stop is unanswered: the simulated robot's reports would replace that warning.
  const offerPractice =
    (state === 'disconnected' || state === 'error') && s.stop === null && s.reportedStop !== true;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void connect(host || (state === 'reconnecting' ? (s.conn?.host ?? '') : ''));
  };

  if (s.conn?.practice) {
    return (
      <div className="connect">
        <p>
          <strong>This is practice with a simulated robot.</strong> Nothing real moves, and the
          E-stop here stops only the simulated robot.
        </p>
        <p>
          Draw, plan and rehearse routes on a sample map under <a href="#/maps">Maps and routes</a>.
          Programs, files, driving and trips are off. What you plan stays in a practice folder on
          this computer and is not sent to a robot.
        </p>
        <button type="button" className="btn" disabled={blocked} onClick={() => void askDisconnect()}>
          Leave practice
        </button>
      </div>
    );
  }

  return (
    <div className="connect">
      <ol className="steps" aria-label="Connection steps">
        {report.steps.map((step) => {
          const Icon = ICONS[step.state];
          return (
            <li key={step.name} className={'step step-' + step.state}>
              <Icon size={18} aria-hidden="true" />
              <span>{step.name}</span>
              <span className="step-word">{STEP_WORDS[step.state]}</span>
            </li>
          );
        })}
      </ol>

      {report.failure ? (
        <div className="failure" role="status">
          <p>
            <strong>What failed:</strong> {report.failure.what}
          </p>
          <p>
            <strong>Try next:</strong> {report.failure.next}
          </p>
        </div>
      ) : null}
      {s.requestError && s.requestError !== report.failure?.what ? (
        <p className="failure" role="alert">
          The request failed: {s.requestError}
        </p>
      ) : null}

      {!studio && !s.refused ? (
        <button type="button" className="btn primary" onClick={retryEventStream}>
          Retry the link to Studio
        </button>
      ) : null}

      {keyNeeded ? (
        <button
          type="button"
          className="btn primary"
          disabled={blocked}
          onClick={() => void setupKeyLogin()}
        >
          Set up key login
        </button>
      ) : null}

      {state === 'connected' ? (
        <dl className="rows readouts" aria-label="Connection">
          <div>
            <dt>Robot</dt>
            <dd className="mono">{s.conn?.host || 'unknown'}</dd>
          </div>
          <div>
            <dt>Reached over</dt>
            <dd>{routeWords(s.conn?.via) ?? 'unknown'}</dd>
          </div>
          <div>
            <dt>Connected since</dt>
            <dd>{s.connectedAt ? fmtClock(s.connectedAt / 1000) : 'unknown'}</dd>
          </div>
          {found?.ms != null ? (
            <div>
              <dt>Answer time</dt>
              <dd>{Math.round(found.ms)} ms</dd>
            </div>
          ) : null}
          {s.hello ? (
            <div>
              <dt>Robot program</dt>
              <dd>
                {s.hello.fake
                  ? 'Simulated robot: nothing real moves'
                  : s.hello.ros
                    ? `ROS 2 ${s.hello.ros_distro ?? ''}`.trim()
                    : 'ROS is not available on the robot'}
              </dd>
            </div>
          ) : null}
        </dl>
      ) : null}

      {state === 'connected' ? (
        <button type="button" className="btn" disabled={blocked} onClick={() => void askDisconnect()}>
          Disconnect
        </button>
      ) : (
        <form onSubmit={submit}>
          <label htmlFor="robot-address">Robot address (leave empty to search for it)</label>
          <input
            id="robot-address"
            value={host}
            onChange={(e) => setHost(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          <button
            type="submit"
            className={studio && !keyNeeded ? 'btn primary' : 'btn'}
            disabled={blocked || underWay}
          >
            {state === 'reconnecting' ? 'Try again now' : underWay ? 'Connecting' : 'Connect'}
          </button>
          {state === 'reconnecting' ? (
            <button type="button" className="btn" onClick={() => void stopReconnecting()}>
              Stop trying
            </button>
          ) : null}
          <button
            type="button"
            className="btn"
            disabled={blocked || underWay}
            onClick={() => void findRobot()}
          >
            List robots nearby
          </button>
          <button
            type="button"
            className="btn"
            disabled={blocked || underWay}
            onClick={() => void searchNetwork()}
          >
            Search the whole network
          </button>
        </form>
      )}

      {s.search ? (
        <p role="status">
          Searching the network{s.search.total ? `: ${s.search.done} of ${s.search.total}` : ''}.
        </p>
      ) : null}
      {s.searched && state !== 'connected' ? (
        s.candidates.length ? (
          <ul className="candidates" aria-label="Devices found">
            {s.candidates.map((c) => (
              <li key={c.host}>
                <span>
                  <span className="mono">{c.host}</span>
                  {c.label ? ' ' + c.label : ''}
                  {c.via ? <span className="muted"> via {routeWords(c.via)}</span> : null}
                  {c.ms != null && c.reachable ? (
                    <span className="muted"> {Math.round(c.ms)} ms</span>
                  ) : null}
                  {c.reachable ? '' : ' (no answer)'}
                </span>
                <button
                  type="button"
                  className="btn"
                  disabled={blocked || !c.reachable}
                  aria-label={'Connect to ' + c.host}
                  onClick={() => void connect(c.host)}
                >
                  Connect
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p role="status">No device with ssh answered.</p>
        )
      ) : null}

      {offerPractice ? (
        <section aria-label="Practice with no robot">
          <h3>No robot here?</h3>
          {noPractice ? (
            <p className="muted">{noPractice}</p>
          ) : (
            <>
              <p className="muted">
                Plan and rehearse routes on a sample map with a simulated robot. Its E-stop cannot
                reach a real robot, so do this only when no robot is running.
              </p>
              <button
                type="button"
                className="btn"
                disabled={blocked}
                onClick={() => void startPractice()}
              >
                Practise with no robot
              </button>
            </>
          )}
        </section>
      ) : null}

      <div className="actions">
        <a className="btn" href="#/robot/setup">
          Setup wizard
        </a>
        {report.failure ? (
          <a className="btn" href="#/robot/help">
            Diagnostics
          </a>
        ) : null}
      </div>
    </div>
  );
}
