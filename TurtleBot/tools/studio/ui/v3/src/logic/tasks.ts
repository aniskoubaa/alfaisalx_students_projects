/** The tasks on the left rail, and where each job lives in the current (2.x) interface. */
import { api } from '../../../src/api';

export type TaskId = 'deliver' | 'drive' | 'maps' | 'learn' | 'code' | 'robot';

export interface OldLink {
  /** A screen of the 2.x interface. */
  route: string;
  label: string;
}

export interface Task {
  id: TaskId;
  label: string;
  /** What the task is for. */
  blurb: string;
  /** The first link is the primary one. */
  links: OldLink[];
}

export const TASKS: readonly Task[] = [
  {
    id: 'deliver',
    label: 'Deliver',
    blurb: 'Delivery routes and the state of a trip.',
    links: [{ route: '/routes', label: 'Open Routes' }],
  },
  {
    id: 'drive',
    label: 'Drive',
    blurb: 'Joystick and keyboard driving.',
    links: [
      { route: '/live', label: 'Open Drive' },
      { route: '/charts', label: 'Charts' },
    ],
  },
  {
    id: 'maps',
    label: 'Maps and routes',
    blurb: 'Build and save maps, and manage delivery routes.',
    links: [
      { route: '/maps', label: 'Open Maps' },
      { route: '/routes', label: 'Open Routes' },
    ],
  },
  {
    id: 'learn',
    label: 'Learn',
    blurb: 'First steps with the robot.',
    links: [
      { route: '/overview', label: 'Open Home' },
      { route: '/programs', label: 'Programs' },
    ],
  },
  {
    id: 'code',
    label: 'Programs and code',
    blurb: 'Run programs, edit code and copy files.',
    links: [],
  },
  {
    id: 'robot',
    label: 'Robot',
    blurb: 'Connection, setup and checks.',
    links: [
      { route: '/overview', label: 'Setup and Home' },
      { route: '/tools', label: 'Settings and help' },
      { route: '/wifi', label: 'Wi-Fi' },
      { route: '/logs', label: 'Logs' },
      { route: '/topics', label: 'Topics' },
      { route: '/charts', label: 'Charts' },
    ],
  },
];

export const DEFAULT_TASK: TaskId = 'robot';

/** The screens inside a task, shown as tabs. The first one is at the task's own address. */
export const VIEWS: Partial<Record<TaskId, readonly { id: string; label: string }[]>> = {
  code: [
    { id: '', label: 'Programs' },
    { id: 'edit', label: 'Code' },
    { id: 'files', label: 'Files' },
  ],
  robot: [
    { id: '', label: 'Connection' },
    { id: 'menu', label: 'Robot menu' },
  ],
};

export const viewHref = (task: TaskId, view: string): string =>
  '#/' + task + (view ? '/' + view : '');

const parts = (hash: string): string[] => hash.replace(/^#\/?/, '').split('/');

export function taskFromHash(hash: string): TaskId {
  const [id] = parts(hash);
  return TASKS.find((t) => t.id === id)?.id ?? DEFAULT_TASK;
}

/** '' for the task's first screen, also for an address that names none. */
export function viewFromHash(hash: string): string {
  const [, view] = parts(hash);
  return VIEWS[taskFromHash(hash)]?.find((v) => v.id === view)?.id ?? '';
}

/** The token goes before the #, so the 2.x page reads it the way it always does. */
export function oldHref(route: string): string {
  return api().pageUrl('/v2/') + '#' + route;
}
