/**
 * The drawing steps. Every point can be placed by clicking the map and typed or corrected in its
 * fields. Nothing here moves the focus into a field: Escape and Space must keep stopping.
 */
import { Trash2, Undo2 } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { MAX_LINES, MAX_POINTS, MAX_ZONES, parseNum, point } from '../../logic/routeDraft';
import type { Drawing, LineDraft, XY, ZoneDraft } from '../../logic/routeDraft';
import { useRouteStore } from '../../state/routes';
import type { ClickMode, Step } from '../../state/routes';

export function NumberField({
  label,
  name,
  value,
  onChange,
  lo,
  hi,
  optional = false,
}: {
  /** The short word shown above the field. */
  label: string;
  /** The full name for a screen reader and for tests. */
  name: string;
  value: string;
  onChange: (value: string) => void;
  lo?: number;
  hi?: number;
  optional?: boolean;
}) {
  const endTyping = useRouteStore((s) => s.endTyping);
  const bad = value === '' ? false : parseNum(value, lo, hi) === null;
  return (
    <label className="num">
      <span aria-hidden="true">{label}</span>
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        aria-label={name}
        aria-invalid={bad || (!optional && value === '') || undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={endTyping}
      />
    </label>
  );
}

function RemoveButton({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <button type="button" className="btn icon" aria-label={name} title={name} onClick={onClick}>
      <Trash2 size={16} aria-hidden="true" />
    </button>
  );
}

export function UndoButton() {
  const canUndo = useRouteStore((s) => s.history.past.length > 0);
  const undo = useRouteStore((s) => s.undo);
  return (
    <button type="button" className="btn" disabled={!canUndo} onClick={undo}>
      <Undo2 size={16} aria-hidden="true" />
      Undo
    </button>
  );
}

function StepFoot({ next, label, ready }: { next: Step; label: string; ready: boolean }) {
  const setStep = useRouteStore((s) => s.setStep);
  return (
    <div className="actions">
      <button type="button" className="btn primary" disabled={!ready} onClick={() => setStep(next)}>
        {label}
      </button>
      <UndoButton />
    </div>
  );
}

function ClickChoice({ legend, options }: { legend: string; options: Array<[ClickMode, string]> }) {
  const mode = useRouteStore((s) => s.clickMode);
  const setMode = useRouteStore((s) => s.setClickMode);
  return (
    <fieldset className="choice">
      <legend>{legend}</legend>
      {options.map(([value, text]) => (
        <label key={value}>
          <input
            type="radio"
            name="click-mode"
            checked={mode === value}
            onChange={() => setMode(value)}
          />
          {text}
        </label>
      ))}
    </fieldset>
  );
}

export function DockStep() {
  const dock = useRouteStore((s) => s.draft.dock);
  const draw = useRouteStore((s) => s.draw);
  const set = (field: keyof Drawing['dock']) => (value: string) =>
    draw((d) => ({ dock: { ...d.dock, [field]: value } }), 'dock.' + field);
  const ready = !!point(dock) && parseNum(dock.yaw, -360, 360) !== null;
  return (
    <>
      <h3>Where is the dock?</h3>
      <p>
        Click the dock on the map, then click the way the robot faces while it sits on the dock. It
        faces the dock, not the room. The route starts 0.7 m behind it.
      </p>
      <ClickChoice
        legend="A click on the map sets"
        options={[
          ['position', 'the dock position'],
          ['facing', 'the facing direction'],
        ]}
      />
      <div className="fields">
        <NumberField label="x (m)" name="Dock x" value={dock.x} onChange={set('x')} />
        <NumberField label="y (m)" name="Dock y" value={dock.y} onChange={set('y')} />
        <NumberField
          label="Facing"
          name="Dock facing in degrees"
          value={dock.yaw}
          lo={-360}
          hi={360}
          onChange={set('yaw')}
        />
      </div>
      <p className="muted">
        Facing in degrees on the map: 0 is right, 90 is up, 180 is left, -90 is down.
      </p>
      <StepFoot next="out" label="Next: the way to the pickup" ready={ready} />
    </>
  );
}

function AddPoint({ list, name }: { list: 'out' | 'back'; name: string }) {
  const [fresh, setFresh] = useState<XY>({ x: '', y: '' });
  const draw = useRouteStore((s) => s.draw);
  const count = useRouteStore((s) => s.draft[list].length);
  const ready = !!point(fresh) && count < MAX_POINTS;
  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    draw((d) => ({ [list]: [...d[list], { x: fresh.x.trim(), y: fresh.y.trim() }] }));
    setFresh({ x: '', y: '' });
  };
  return (
    <form className="row" onSubmit={add} aria-label={`Add a point to the ${name}`}>
      <NumberField
        label="New x"
        name={`New ${name} x`}
        value={fresh.x}
        optional
        onChange={(x) => setFresh((f) => ({ ...f, x }))}
      />
      <NumberField
        label="New y"
        name={`New ${name} y`}
        value={fresh.y}
        optional
        onChange={(y) => setFresh((f) => ({ ...f, y }))}
      />
      <button type="submit" className="btn" disabled={!ready}>
        Add point
      </button>
    </form>
  );
}

function PointList({
  list,
  name,
  rowName,
}: {
  list: 'out' | 'back';
  name: string;
  rowName: (index: number, count: number) => string;
}) {
  const points = useRouteStore((s) => s.draft[list]);
  const draw = useRouteStore((s) => s.draw);
  const set = (i: number, field: keyof XY) => (value: string) =>
    draw(
      (d) => ({ [list]: d[list].map((p, j) => (j === i ? { ...p, [field]: value } : p)) }),
      `${list}.${i}.${field}`,
    );
  return (
    <>
      <ol className="rows" aria-label={`Points of the ${name}`}>
        {points.map((p, i) => {
          const label = rowName(i, points.length);
          const full = `${label} of the ${name}`;
          return (
            <li key={i} className="row">
              <span className="row-name">{label}</span>
              <NumberField label="x" name={`${full}, x`} value={p.x} onChange={set(i, 'x')} />
              <NumberField label="y" name={`${full}, y`} value={p.y} onChange={set(i, 'y')} />
              <RemoveButton
                name={`Remove ${full}`}
                onClick={() => draw((d) => ({ [list]: d[list].filter((_, j) => j !== i) }))}
              />
            </li>
          );
        })}
      </ol>
      <AddPoint list={list} name={name} />
      {points.length >= MAX_POINTS ? <p className="muted">That is the most points.</p> : null}
    </>
  );
}

export function OutStep() {
  const points = useRouteStore((s) => s.draft.out);
  const yaw = useRouteStore((s) => s.draft.pickupYaw);
  const draw = useRouteStore((s) => s.draw);
  return (
    <>
      <h3>The way to the pickup</h3>
      <p>
        Click the places the robot drives through, in order. The last point is the pickup. A path
        along the walls is planned between them.
      </p>
      <PointList
        list="out"
        name="way out"
        rowName={(i, n) => (i === n - 1 ? 'Pickup' : `Point ${i + 1}`)}
      />
      {points.length ? (
        <>
          <div className="fields">
            <NumberField
              label="Pickup facing (optional)"
              name="Pickup facing in degrees"
              value={yaw}
              lo={-360}
              hi={360}
              optional
              onChange={(value) => draw(() => ({ pickupYaw: value }), 'pickupYaw')}
            />
          </div>
          <p className="muted">Leave empty to keep the direction of travel.</p>
        </>
      ) : null}
      <StepFoot
        next="back"
        label="Next: the way back"
        ready={points.length > 0 && points.every((p) => point(p))}
      />
    </>
  );
}

export function BackStep() {
  const points = useRouteStore((s) => s.draft.back);
  return (
    <>
      <h3>The way back (optional)</h3>
      <p>
        Without points the way back is the way out reversed. Click places to drive back another way,
        in order from the pickup to the dock.
      </p>
      <PointList list="back" name="way back" rowName={(i) => `Point ${i + 1}`} />
      <StepFoot
        next="areas"
        label={points.length ? 'Next: keepouts and slow zones' : 'Next: same way back'}
        ready={points.every((p) => point(p))}
      />
    </>
  );
}

const NO_LINE: LineDraft = { x1: '', y1: '', x2: '', y2: '' };
const NEW_ZONE: ZoneDraft = { x: '', y: '', radius: '1', speed: '50' };

function Lines() {
  const lines = useRouteStore((s) => s.draft.lines);
  const draw = useRouteStore((s) => s.draw);
  const [fresh, setFresh] = useState<LineDraft>(NO_LINE);
  const ready = Object.values(fresh).every((v) => parseNum(v) !== null) && lines.length < MAX_LINES;
  const names: Array<[keyof LineDraft, string]> = [
    ['x1', 'from x'],
    ['y1', 'from y'],
    ['x2', 'to x'],
    ['y2', 'to y'],
  ];
  return (
    <>
      <h4>Keepout lines</h4>
      <ol className="rows rows-wide" aria-label="Keepout lines">
        {lines.map((line, i) => (
          <li key={i} className="row">
            <span className="row-name">Line {i + 1}</span>
            {names.map(([field, word]) => (
              <NumberField
                key={field}
                label={word}
                name={`Keepout line ${i + 1}, ${word}`}
                value={line[field]}
                onChange={(value) =>
                  draw(
                    (d) => ({
                      lines: d.lines.map((l, j) => (j === i ? { ...l, [field]: value } : l)),
                    }),
                    `line.${i}.${field}`,
                  )
                }
              />
            ))}
            <RemoveButton
              name={`Remove keepout line ${i + 1}`}
              onClick={() => draw((d) => ({ lines: d.lines.filter((_, j) => j !== i) }))}
            />
          </li>
        ))}
      </ol>
      <form
        className="row"
        aria-label="Add a keepout line"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready) return;
          draw((d) => ({ lines: [...d.lines, fresh] }));
          setFresh(NO_LINE);
        }}
      >
        {names.map(([field, word]) => (
          <NumberField
            key={field}
            label={word}
            name={`New keepout line, ${word}`}
            value={fresh[field]}
            optional
            onChange={(value) => setFresh((f) => ({ ...f, [field]: value }))}
          />
        ))}
        <button type="submit" className="btn" disabled={!ready}>
          Add line
        </button>
      </form>
    </>
  );
}

function Zones() {
  const zones = useRouteStore((s) => s.draft.zones);
  const draw = useRouteStore((s) => s.draw);
  const [fresh, setFresh] = useState<ZoneDraft>(NEW_ZONE);
  const fields: Array<[keyof ZoneDraft, string, number | undefined, number | undefined]> = [
    ['x', 'x', undefined, undefined],
    ['y', 'y', undefined, undefined],
    ['radius', 'radius (m)', 0.05, 100],
    ['speed', 'speed (%)', 10, 100],
  ];
  const ready =
    fields.every(([f, , lo, hi]) => parseNum(fresh[f], lo, hi) !== null) &&
    zones.length < MAX_ZONES;
  return (
    <>
      <h4>Slow zones</h4>
      <ol className="rows rows-wide" aria-label="Slow zones">
        {zones.map((zone, i) => (
          <li key={i} className="row">
            <span className="row-name">Zone {i + 1}</span>
            {fields.map(([field, word, lo, hi]) => (
              <NumberField
                key={field}
                label={word}
                name={`Slow zone ${i + 1}, ${word}`}
                value={zone[field]}
                lo={lo}
                hi={hi}
                onChange={(value) =>
                  draw(
                    (d) => ({
                      zones: d.zones.map((z, j) => (j === i ? { ...z, [field]: value } : z)),
                    }),
                    `zone.${i}.${field}`,
                  )
                }
              />
            ))}
            <RemoveButton
              name={`Remove slow zone ${i + 1}`}
              onClick={() => draw((d) => ({ zones: d.zones.filter((_, j) => j !== i) }))}
            />
          </li>
        ))}
      </ol>
      <form
        className="row"
        aria-label="Add a slow zone"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready) return;
          draw((d) => ({ zones: [...d.zones, fresh] }));
          setFresh(NEW_ZONE);
        }}
      >
        {fields.map(([field, word, lo, hi]) => (
          <NumberField
            key={field}
            label={word}
            name={`New slow zone, ${word}`}
            value={fresh[field]}
            lo={lo}
            hi={hi}
            optional
            onChange={(value) => setFresh((f) => ({ ...f, [field]: value }))}
          />
        ))}
        <button type="submit" className="btn" disabled={!ready}>
          Add zone
        </button>
      </form>
    </>
  );
}

export function AreasStep() {
  const lineStart = useRouteStore((s) => s.lineStart);
  return (
    <>
      <h3>Keepouts and slow zones (optional)</h3>
      <p>
        A keepout line closes a way, for example a glass door the lidar does not see. In a slow zone
        the robot drives at part of its speed.
      </p>
      <ClickChoice
        legend="A click on the map adds"
        options={[
          ['line', 'a keepout line (two clicks)'],
          ['zone', 'a slow zone'],
        ]}
      />
      {lineStart ? <p role="status">Click where the keepout line ends.</p> : null}
      <Lines />
      <Zones />
      <StepFoot next="plan" label="Next: name and plan" ready />
    </>
  );
}
