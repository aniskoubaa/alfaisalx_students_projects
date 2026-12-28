import { clock } from '../logic/timeline';
import { useStore } from '../state/store';

const WORD = { info: '', warn: 'Warning: ', bad: 'Problem: ' };

export function Timeline() {
  const entries = useStore((s) => s.entries);
  return (
    <section className="timeline" aria-labelledby="timeline-title">
      <h2 id="timeline-title">What happened</h2>
      {entries.length ? (
        // Scrolls on its own, so it must be reachable by keyboard.
        <ol tabIndex={0} aria-label="Events, newest first">
          {[...entries].reverse().map((e) => (
            <li key={e.key} className={'tone-' + e.tone}>
              <time dateTime={new Date(e.at).toISOString()}>{clock(e.at)}</time>
              <span>
                {WORD[e.tone]}
                {e.text}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="muted">Nothing has happened yet in this window.</p>
      )}
    </section>
  );
}
