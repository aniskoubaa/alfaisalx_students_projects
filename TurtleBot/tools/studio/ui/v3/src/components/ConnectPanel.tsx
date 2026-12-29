import { CircleCheck, CircleDashed, CircleHelp, CircleX, LoaderCircle } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { FormEvent } from 'react';
import { STEP_WORDS, connectionReport } from '../logic/connection';
import type { StepState } from '../logic/connection';
import { isLive } from '../logic/robot';
import { useNow } from '../logic/useNow';
import {
  connect,
  disconnect,
  findRobot,
  searchNetwork,
  setupKeyLogin,
  stopReconnecting,
} from '../state/actions';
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

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void connect(host || (state === 'reconnecting' ? (s.conn?.host ?? '') : ''));
  };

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
        <button type="button" className="btn" disabled={blocked} onClick={() => void disconnect()}>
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
    </div>
  );
}
