/**
 * Disconnecting on purpose. Once Studio is off the robot it can stop nothing there, so while the
 * robot may move it asks first. Kept apart from actions.tsx, which programs.tsx imports.
 */
import { api } from '../../../src/api';
import { disconnect } from './actions';
import { confirm } from './dialogs';
import { endDrive, useDrive } from './drive';
import { stopRun } from './programs';
import { useRuns } from './runs';
import { useStore } from './store';
import { stopTrip, useTripStore } from './trip';

interface Active {
  words: string;
  stop: () => void;
}

/** What may still be moving the robot, and how to stop each. */
function active(): Active[] {
  const { runs, action, starting } = useRuns.getState();
  const trip = useTripStore.getState();
  const out: Active[] = Object.values(runs)
    .filter((r) => r.heard && !r.ended && r.motion)
    .map((r) => ({ words: `The program ${r.name}`, stop: () => void stopRun(r.id) }));
  if (trip.mayRun || trip.stopping) {
    out.push({ words: 'A delivery trip may be under way', stop: () => void stopTrip() });
  }
  if (action) {
    out.push({
      words: action === 'dock' ? 'Docking' : 'Undocking',
      stop: () =>
        void api()
          .bridge('cancel_action', { name: action })
          .then((r) => {
            if (r.ok) return;
            useStore.getState().notify('bad', `Stopping failed: ${r.error} Press E-stop.`);
          }),
    });
  } else if (starting) {
    out.push({
      words: `Starting ${starting}`,
      // Nothing to stop yet: it has not reached the robot, or has not been reported.
      stop: () =>
        useStore
          .getState()
          .notify(
            'bad',
            `${starting} is still starting, so it could not be stopped. Press E-stop if the robot moves.`,
          ),
    });
  }
  if (useDrive.getState().phase !== 'off') {
    out.push({ words: 'Driving from this window', stop: () => endDrive('You stopped driving.') });
  }
  return out;
}

export async function askDisconnect(): Promise<void> {
  // Practice moves nothing real.
  const list = useStore.getState().conn?.practice ? [] : active();
  if (!list.length) return disconnect();
  const ok = await confirm({
    title: 'Disconnect while the robot may move?',
    body: (
      <>
        <p>Still running:</p>
        <ul>
          {list.map((a) => (
            <li key={a.words}>{a.words}</li>
          ))}
        </ul>
        <p>
          <strong>Studio cannot stop it once disconnected</strong>, and neither can its E-stop.
        </p>
        <p>
          After <strong>Stop it first</strong> Studio stays connected. Check that the robot has
          stopped, then disconnect.
        </p>
      </>
    ),
    confirmLabel: 'Disconnect without stopping',
    danger: true,
    other: { label: 'Stop it first', run: () => active().forEach((a) => a.stop()) },
  });
  if (ok) await disconnect();
}
