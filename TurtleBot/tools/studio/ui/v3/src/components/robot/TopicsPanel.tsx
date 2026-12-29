/** The robot's topics, and up to four of them watched live. */
import { useEffect } from 'react';
import { MAX_WATCHES, filterTopics, messageText, rateText } from '../../../../src/lib/topics';
import { useStore } from '../../state/store';
import { loadTopics, unwatch, useTopics, watchTopic } from '../../state/topics';

export function TopicsPanel() {
  const connected = useStore((s) => s.sse.state === 'open' && s.conn?.state === 'connected');
  const { topics, loaded, loading, error, filter, watches, pending } = useTopics();
  const list = filterTopics(topics, filter);
  const ids = Object.keys(watches);
  const full = ids.length >= MAX_WATCHES;

  useEffect(() => {
    if (connected && !useTopics.getState().loaded) void loadTopics();
  }, [connected]);

  return (
    <>
      <div className="list-head">
        <h3>
          Watching ({ids.length} of {MAX_WATCHES})
        </h3>
      </div>
      {ids.length ? (
        ids.map((id) => {
          const w = watches[id] as (typeof watches)[string];
          return (
            <section key={id} className="result" aria-label={`Watching ${w.topic}`}>
              <div className="list-head">
                <strong>
                  {w.topic} <span className="muted">{rateText(w.rate)}</span>
                </strong>
                <button
                  type="button"
                  className="btn"
                  aria-label={`Stop watching ${w.topic}`}
                  onClick={() => void unwatch(id)}
                >
                  Unwatch
                </button>
              </div>
              <pre className="output" tabIndex={0} aria-label={`Latest message of ${w.topic}`}>
                {messageText(w.data)}
              </pre>
            </section>
          );
        })
      ) : (
        <p className="muted">Nothing watched yet. Pick a topic below to watch its messages live.</p>
      )}

      <div className="list-head">
        <h3>Topics</h3>
        <button
          type="button"
          className="btn"
          aria-label="Refresh topics"
          disabled={!connected || loading}
          onClick={() => void loadTopics()}
        >
          Refresh
        </button>
      </div>
      <input
        type="search"
        placeholder="Filter by name or type"
        aria-label="Filter topics"
        value={filter}
        onChange={(e) => useTopics.setState({ filter: e.target.value })}
      />
      {error ? (
        <p className="failure" role="alert">
          Could not list the topics: {error}
        </p>
      ) : null}
      {list.length ? (
        <ul className="routes" aria-label="Topics">
          {list.map((t) => {
            const watching = Object.values(watches).some((w) => w.topic === t.name);
            return (
              <li key={t.name}>
                <div>
                  <strong>{t.name}</strong>
                  <span className="muted">
                    {(t.types ?? []).join(', ')}
                    {t.publishers === undefined ? '' : `, publishers: ${t.publishers}`}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn"
                  aria-label={watching ? `Watching ${t.name}` : `Watch ${t.name}`}
                  disabled={watching || full || pending.includes(t.name)}
                  onClick={() => void watchTopic(t.name)}
                >
                  {watching ? 'Watching' : 'Watch'}
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted">
          {!connected
            ? 'Connect to the robot to list its topics.'
            : loaded && topics.length
              ? 'No topic matches the filter.'
              : loaded
                ? 'The robot reports no topics.'
                : 'Press Refresh to list the topics.'}
        </p>
      )}
    </>
  );
}
