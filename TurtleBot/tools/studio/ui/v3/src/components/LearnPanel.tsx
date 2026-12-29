/** Learn: the beginner mode switch and the first four steps with the robot. */
import { CircleCheck, CircleDashed, CircleHelp } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { oldHref } from '../logic/tasks';
import { lessonSteps, SENSOR_FILE, SPIN_FILE, SPIN_NEEDS, STEP_WORD } from '../logic/lessons';
import type { Step } from '../logic/lessons';
import { isLive } from '../logic/robot';
import { useNow } from '../logic/useNow';
import { setBeginner, usePrefs } from '../state/prefs';
import { dockedNow, undock, useFiles } from '../state/programs';
import { heardRuns, useRuns } from '../state/runs';
import { useStore } from '../state/store';
import { ProgramRunner, useConnected } from './programs/ProgramRunner';
import { useRobotFiles } from './programs/ProgramsPanel';

const ICONS = { done: CircleCheck, todo: CircleDashed, unknown: CircleHelp };

function Lesson({ title, state, children }: { title: string; state: Step; children: ReactNode }) {
  const Icon = ICONS[state];
  return (
    <li>
      <section className="lesson" aria-label={title}>
        <h3>{title}</h3>
        <p className={'lesson-state' + (state === 'done' ? ' tone-ok' : ' muted')}>
          <Icon size={18} aria-hidden="true" />
          {STEP_WORD[state]}
        </p>
        {children}
      </section>
    </li>
  );
}

/** The program's form, or plainly which files are not on the robot. */
function LessonProgram({ name, needs }: { name: string; needs: string[] }) {
  const files = useFiles((s) => s.files);
  const connected = useConnected();
  if (!connected || !files) {
    return <p className="muted">Connect to see whether {name} is on the robot.</p>;
  }
  const have = new Set(files.map((f) => f.name));
  const missing = needs.filter((n) => !have.has(n));
  if (missing.length) {
    return (
      <p className="stale">
        {missing.join(', ')} {missing.length === 1 ? 'is' : 'are'} not on the robot, so this step
        cannot run. Copy {missing.length === 1 ? 'it' : 'them'} from the examples folder with{' '}
        <a href={oldHref('/files')}>Files</a>.
      </p>
    );
  }
  return <ProgramRunner name={name} />;
}

function Undock({ state }: { state: Step }) {
  const starting = useRuns((s) => s.starting);
  const action = useRuns((s) => s.action);
  const [problem, setProblem] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const press = async () => {
    setProblem(null);
    const r = await undock(() => panel.current);
    if (!r.ok) setProblem(r.error);
  };
  return (
    <>
      <p>The robot backs off the dock and turns round. The lidar starts once it is off.</p>
      <div className="actions">
        <button
          type="button"
          className="btn primary"
          disabled={dockedNow() !== true || starting !== null || action !== null}
          onClick={() => void press()}
        >
          Undock
        </button>
      </div>
      {problem ? (
        <p className="stale" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="run-panel" ref={panel} tabIndex={-1} role="region" aria-label="Undocking">
        <p role="status">
          {action === 'undock'
            ? 'Undocking...'
            : state === 'done'
              ? 'The robot is off the dock.'
              : state === 'todo'
                ? 'The robot is on the dock.'
                : 'Studio does not know whether the robot is on the dock.'}
        </p>
      </div>
    </>
  );
}

export function LearnPanel() {
  useRobotFiles();
  const beginner = usePrefs((s) => s.beginner);
  const s = useStore();
  const runs = useRuns((r) => r.runs);
  const heard = useMemo(() => heardRuns(runs), [runs]);
  const now = useNow(500);
  // The simulated robot of practice ticks nothing.
  const practice = s.conn?.practice === true;
  const steps = practice
    ? lessonSteps(false, undefined, [])
    : lessonSteps(isLive(s, now), dockedNow(now), heard);

  return (
    <>
      <label className="dialog-check">
        <input
          type="checkbox"
          role="switch"
          checked={beginner === true}
          disabled={beginner === null}
          onChange={(e) => void setBeginner(e.target.checked)}
        />
        Beginner mode
      </label>
      <p className="muted">
        Forward speed stays at 0.15 m/s or less, nothing that moves starts unless the robot is known
        to be off the dock, and advanced programs are hidden. The current (2.x) interface, opened by
        the links in Studio, does not follow beginner mode.
      </p>
      {practice ? <p>Practice with a simulated robot does not tick any step.</p> : null}
      <ol className="lessons">
        <Lesson title="1. Connect" state={steps.connect}>
          {steps.connect === 'done' ? (
            <p>Studio is hearing from the robot.</p>
          ) : (
            <p>
              <a href="#/robot">Open Robot</a> and press Connect.
            </p>
          )}
        </Lesson>
        <Lesson title="2. Read the sensors" state={steps.sensors}>
          <p>
            Measures what the robot sends and reads its battery. It does not move the robot and
            works on the dock. The lidar is off on the dock, so no scan is reported there.
          </p>
          <LessonProgram name={SENSOR_FILE} needs={[SENSOR_FILE]} />
        </Lesson>
        <Lesson title="3. Undock" state={steps.undock}>
          <Undock state={steps.undock} />
        </Lesson>
        <Lesson title="4. First spin" state={steps.spin}>
          <p>
            One full turn on the spot. Keep half a metre clear all round. A dry run does not tick
            this step.
          </p>
          <LessonProgram name={SPIN_FILE} needs={SPIN_NEEDS} />
        </Lesson>
      </ol>
      <p className="muted">
        After the page is reloaded Studio cannot tell how an earlier run was started, so steps 2 and
        4 tick again only after a new run.
      </p>
    </>
  );
}
