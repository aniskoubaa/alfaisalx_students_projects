import { useRef } from 'react';
import type { PointerEvent } from 'react';
import { axis } from '../../../../src/features/teleop/controller';
import { setStick } from '../../state/drive';

/** The knob's radius: it stays inside the circle. */
const KNOB = 28;

/**
 * On-screen stick. Up drives forward, left turns left. Letting go, or losing the pointer for any
 * reason, sends zero at once.
 */
export function Joystick({ enabled }: { enabled: boolean }) {
  const knob = useRef<HTMLDivElement>(null);
  const pointer = useRef<number | null>(null);

  const place = (x: number, y: number, radius: number) => {
    if (knob.current) {
      const reach = Math.max(0, radius - KNOB);
      knob.current.style.transform = `translate(${x * reach}px, ${y * reach}px)`;
    }
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const radius = box.width / 2;
    let x = (e.clientX - (box.left + radius)) / radius;
    let y = (e.clientY - (box.top + radius)) / radius;
    const length = Math.hypot(x, y);
    if (length > 1) {
      x /= length;
      y /= length;
    }
    place(x, y, radius);
    setStick(axis(-y), axis(-x));
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    if (pointer.current !== e.pointerId) return;
    pointer.current = null;
    place(0, 0, 0);
    setStick(0, 0);
  };

  return (
    <div
      className={'stick' + (enabled ? '' : ' off')}
      role="group"
      aria-label="Drive stick"
      aria-disabled={!enabled}
      onPointerDown={(e) => {
        if (!enabled || pointer.current !== null || e.button > 0) return;
        e.preventDefault();
        pointer.current = e.pointerId;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        move(e);
      }}
      onPointerMove={(e) => {
        if (pointer.current === e.pointerId) move(e);
      }}
      // A finger held still must not open a menu, which would stop the robot.
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
    >
      {['Forward', 'Back', 'Left', 'Right'].map((w) => (
        <span key={w} className={'stick-mark ' + w.toLowerCase()} aria-hidden="true">
          {w}
        </span>
      ))}
      <div ref={knob} className="stick-knob" aria-hidden="true" />
    </div>
  );
}
