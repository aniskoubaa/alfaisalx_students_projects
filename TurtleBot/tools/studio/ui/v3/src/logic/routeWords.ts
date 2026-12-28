/** What the robot says about maps and routes, turned into sentences for the person. */
import type { ApiFailure, RouteCheckAnswer, RouteEntry, TripStatusAnswer } from '../../../src/api';

export type Job = 'plan' | 'rehearse' | 'save' | 'discard' | 'use';
/** read: fetching a list; nothing was changed. */
export type Asked = Job | 'read';

const sentence = (text: string): string => {
  const t = text.trim();
  if (!t) return t;
  const up = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(up) ? up : up + '.';
};

/** The planner counts the points the person drew: via points from 0, then the pickup. */
export function plainPlanner(text: string): string {
  return sentence(
    text
      .replace(/\boutbound\[(\d+)\]/g, (_, i) => `way-out point ${Number(i) + 1}`)
      .replace(/\binbound\[(\d+)\]/g, (_, i) => `way-back point ${Number(i) + 1}`)
      .replace(/\bkeepout_lines\[(\d+)\](\.\w+)?/g, (_, i) => `keepout line ${Number(i) + 1}`)
      .replace(/\bslow_zones\[(\d+)\](\.\w+)?/g, (_, i) => `slow zone ${Number(i) + 1}`)
      .replace(/^goal \(/, 'the pickup (')
      .replace(/^start \(/, 'the start point behind the robot (')
      .replace(/\bdock_pose\b/g, 'the dock position')
      .replace(
        /closer than clearance_m=([\d.]+)/g,
        (_, m) => `closer than the ${m} m safety distance`,
      )
      .replace(/,? or lower clearance_m/g, '')
      .replace(/\bfrom wall_offset_m\b/g, 'from the wanted distance to walls')
      .replace(/ \(use --info\)/g, ''),
  );
}

/** The checker counts the waypoints of the planned route, not the drawn points. */
export function plainFinding(f: RouteCheckAnswer['check']['findings'][number]): string {
  const text = f.message
    .replace(/\boutbound\[(\d+)\]/g, (_, i) => `way-out waypoint ${Number(i) + 1}`)
    .replace(/\binbound\[(\d+)\]/g, (_, i) => `way-back waypoint ${Number(i) + 1}`)
    .replace(/\bdock_pose\b/g, 'the dock')
    .replace(/\bsettings\.max_speed\b|\bmax_speed\b/g, 'the top speed')
    .replace(/\bleg_timeout_s\b/g, 'the time limit of one way')
    .replace(/\bmin_battery_start\b/g, 'the lowest battery to start with')
    .replace(/\bpickup_timeout_s\b/g, 'the wait at the pickup')
    .replace(/\bhandoff_timeout_s\b/g, 'the wait at the hand-off')
    .replace(/\bhands_clear_s\b/g, 'the hands-clear wait');
  return `${f.level === 'error' ? 'Error' : 'Warning'}: ${sentence(text)}`;
}

export function checkHeadline(c: RouteCheckAnswer['check']): string {
  const n = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
  if (!c.ok || c.errors) {
    return `The route check found ${n(c.errors, 'error')}. This route cannot be saved.`;
  }
  if (c.warnings) return `The route check found ${n(c.warnings, 'warning')}. Read them first.`;
  return 'The route check found no problems.';
}

/** A failed request as a sentence: what happened and, where it helps, what to do. */
export function explainFailure(job: Asked, failure: ApiFailure, name = ''): string {
  const error = failure.error;
  if (failure.exists) {
    return `A route named ${name} already exists on the robot. Choose another name.`;
  }
  if (/^not connected/i.test(error)) {
    return 'Studio is not connected to the robot. Connect under Robot, then try again.';
  }
  const late = /^timeout after (\d+) s/.exec(error);
  if (late || (failure.network && /did not answer within/.test(error))) {
    const after = {
      read: 'Try again.',
      plan: 'The robot may still be planning. Wait a moment, then plan again.',
      rehearse: 'Try the rehearsal again.',
      save: 'It is not known whether the route was saved. Look at the route list below.',
      discard: 'It is not known whether the plan was removed. Planning again replaces it.',
      use: 'It is not known whether the route was changed. Look at the route list below.',
    }[job];
    return `No answer came back in time. ${after}`;
  }
  const blocked = /^no path from (\([^)]*\)) to (\([^)]*\))/.exec(error);
  if (blocked) {
    return (
      `The path is blocked: no way was found from ${blocked[1]} to ${blocked[2]}. ` +
      'A keepout line may close the corridor, the passage may be too narrow, or the map may ' +
      'have unknown (grey) cells across the way. Move a point or a keepout line and plan again.'
    );
  }
  return plainPlanner(error);
}

export interface TripState {
  mission_running: boolean;
  stack_running: boolean;
}

export const tripOf = (t: TripStatusAnswer): TripState => ({
  mission_running: t.mission_running,
  stack_running: t.stack_running,
});

export function routeStatus(r: Pick<RouteEntry, 'valid' | 'missing'>): string {
  if (r.valid) return 'Complete';
  return r.missing.length ? `Incomplete: missing ${r.missing.join(', ')}` : 'Incomplete';
}

/** Why a route cannot be made the current one now, or null. The same rules as in 2.x. */
export function cannotUse(
  route: RouteEntry,
  current: string | null,
  trip: TripState | null,
): string | null {
  if (route.name === current) return 'This is the current route.';
  if (!route.valid) return `${routeStatus(route)}.`;
  if (trip?.mission_running) return 'A trip is running. Wait until it has finished.';
  if (trip?.stack_running) return 'The navigation stack is running. Stop it first.';
  return null;
}
