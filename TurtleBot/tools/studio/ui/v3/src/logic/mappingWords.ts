/** The words for a finished mapping operation (the current interface's words). */
import type { MappingResult } from '../../../src/api';

export function resultText(r: MappingResult): { tone: 'info' | 'bad'; text: string } {
  const what =
    r.op === 'start' ? 'Starting mapping' : r.op === 'save' ? 'Saving the map' : 'Stopping';
  if (r.ok) {
    const text =
      r.op === 'save'
        ? `Map saved${r.name ? ' as ' + r.name : ''}.`
        : r.op === 'start'
          ? 'Mapping has started.'
          : 'Mapping has stopped.';
    return { tone: 'info', text };
  }
  return { tone: 'bad', text: `${what} failed. ${r.error ?? 'The robot gave no reason.'}` };
}
