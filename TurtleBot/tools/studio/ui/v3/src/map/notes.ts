/** What to say on the map when something is missing or old. */

export const SCAN_STALE_MS = 1500;
export const POSE_STALE_MS = 1500;

export interface NoteInput {
  connected: boolean;
  docked: boolean | null;
  hasMap: boolean;
  /** Age in ms, null when nothing has arrived. */
  poseAge: number | null;
  scanAge: number | null;
  /** The robot's position is placed on the map (not only counted from the wheels). */
  placed: boolean;
}

export function mapNotes(n: NoteInput): string[] {
  if (!n.connected) {
    return [
      n.hasMap
        ? 'Not connected. This is the last map received, not a live one.'
        : 'No map and no data: not connected to a robot.',
    ];
  }
  const notes: string[] = [];
  if (!n.hasMap) notes.push('No map yet. A map appears here while the robot is mapping.');
  if (n.poseAge === null) notes.push('No robot position data yet.');
  else {
    if (n.poseAge > POSE_STALE_MS) notes.push('The robot position is old.');
    if (n.hasMap && !n.placed) {
      notes.push('The robot position on this map is not known yet, so it is not drawn.');
    } else if (!n.hasMap) {
      notes.push('The robot is drawn where the wheels say it is, without a map.');
    }
  }
  if (n.scanAge === null) {
    notes.push(
      n.docked === true
        ? 'No lidar data. The lidar is off while the robot is docked.'
        : 'No lidar data yet.',
    );
  } else if (n.scanAge > SCAN_STALE_MS) {
    notes.push(
      n.docked === true
        ? 'The lidar is off while the robot is docked.'
        : 'The lidar data is old and shown dimmed.',
    );
  }
  return notes;
}
