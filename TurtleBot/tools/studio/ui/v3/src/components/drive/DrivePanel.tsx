/** Drive: arm, drive with the stick or the keys, disarm; dock and undock. */
import { useEffect, useRef, useState } from 'react';
import { MIN_LIMITS, fmtVelocity } from '../../../../src/features/teleop/controller';
import { useNow } from '../../logic/useNow';
import {
  armBlocker,
  armDrive,
  changeLimits,
  effectiveLimits,
  endDrive,
  linearCap,
  loadLimits,
  useDrive,
  watchDrive,
} from '../../state/drive';
import { usePrefs } from '../../state/prefs';
import { dock, dockedNow, undock } from '../../state/programs';
import type { Outcome } from '../../state/programs';
import { useRuns } from '../../state/runs';
import { useStore } from '../../state/store';
import { Joystick } from './Joystick';

function Speed({
  label,
  unit,
  value,
  min,
  max,
  step,
  onChange,
  done,
}: {
  label: string;
  unit: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  /** The pointer let go: the arrow keys must drive again, not move the slider. */
  done: () => void;
}) {
  return (
    <label className="speed">
      <span className="speed-head">
        {label}
        <strong>
          {value.toFixed(2)} {unit}
        </strong>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={`${value.toFixed(2)} ${unit}`}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={done}
      />
      <span className="muted">
        {min.toFixed(2)} to {max.toFixed(2)} {unit}
      </span>
    </label>
  );
}

export function DrivePanel() {
  // The whole store: the blockers below read it.
  useStore();
  useNow(500);
  const d = useDrive();
  const beginner = usePrefs((s) => s.beginner);
  const action = useRuns((s) => s.action);
  const starting = useRuns((s) => s.starting);
  useRuns((s) => s.runs);
  const [refused, setRefused] = useState<string | null>(null);
  const pad = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const stop = watchDrive();
    void loadLimits();
    return stop;
  }, []);

  const armed = d.phase === 'armed';
  const blocker = armed ? null : armBlocker();
  const docked = dockedNow();
  const limits = effectiveLimits(d, beginner);
  const focusPad = () => pad.current?.focus({ preventScroll: true });
  const run = async (job: (panel: () => HTMLElement | null) => Promise<Outcome>) => {
    setRefused(null);
    const r = await job(() => pad.current);
    if (!r.ok) setRefused(r.error);
  };

  return (
    <div className="drive">
      <p className={'drive-state' + (armed ? ' tone-warn' : '')} role="status">
        {armed
          ? 'Driving is armed: the keys and the stick move the robot.'
          : d.phase === 'arming'
            ? 'Arming.'
            : 'Driving is off.'}
      </p>
      {armed ? (
        <button
          key="disarm"
          type="button"
          className="btn big"
          onClick={() => {
            endDrive('You switched driving off.');
            focusPad();
          }}
        >
          Disarm driving
        </button>
      ) : (
        <button
          key="arm"
          type="button"
          className="btn primary big"
          disabled={blocker !== null || d.phase !== 'off' || starting !== null}
          onClick={() => void run(armDrive)}
        >
          Arm driving
        </button>
      )}
      {!armed && blocker ? <p className="muted">{blocker}</p> : null}
      {!armed && refused ? (
        <p className="stale" role="alert">
          {refused}
        </p>
      ) : !armed && d.reason ? (
        <p className="stale" role="status">
          Driving stopped. {d.reason}
        </p>
      ) : null}

      <div className="drive-pad" ref={pad} tabIndex={-1} role="group" aria-label="Drive pad">
        <Joystick key={d.stickKey} enabled={armed} />
        <p className="muted">
          Drag the stick, or hold W, A, S, D or the arrow keys. Let go to stop. Space or Escape is
          the E-stop.
        </p>
      </div>
      <p>
        <span className="muted">The robot is told </span>
        <span data-testid="drive-echo">
          {d.echo ? fmtVelocity(d.echo.vx, d.echo.wz) : 'nothing yet'}
        </span>
        {d.moving ? <strong className="tone-warn"> Moving</strong> : null}
      </p>

      <Speed
        label="Top speed"
        unit="m/s"
        value={limits.linear}
        min={MIN_LIMITS.linear}
        max={linearCap(beginner, d.caps.linear)}
        step={0.01}
        done={focusPad}
        onChange={(linear) => changeLimits({ linear, angular: d.limits.angular })}
      />
      {beginner === false ? null : (
        <p className="muted">
          {beginner
            ? 'Beginner mode: forward and back are limited to 0.15 m/s.'
            : 'Beginner mode is not known yet: limited to 0.15 m/s.'}
        </p>
      )}
      <Speed
        label="Turn rate"
        unit="rad/s"
        value={limits.angular}
        min={MIN_LIMITS.angular}
        max={d.caps.angular}
        step={0.05}
        done={focusPad}
        onChange={(angular) => changeLimits({ linear: d.limits.linear, angular })}
      />

      <h3>Dock</h3>
      <div className="actions">
        <button
          type="button"
          className="btn"
          disabled={docked !== true || action !== null || starting !== null}
          onClick={() => void run(undock)}
        >
          Undock
        </button>
        <button
          type="button"
          className="btn"
          disabled={docked !== false || action !== null || starting !== null}
          onClick={() => void run(dock)}
        >
          Dock
        </button>
      </div>
      <p className="muted" role="status">
        {action === 'dock' || action === 'undock'
          ? `The robot is ${action}ing. Space, Escape or E-stop stops it.`
          : docked === undefined
            ? 'Dock state: unknown.'
            : docked
              ? 'The robot is on the dock.'
              : 'The robot is off the dock.'}
      </p>
    </div>
  );
}
