/** The robot's journal: fetch, filter, copy and save. Reading changes nothing on the robot. */
import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import {
  JOURNAL_LINES,
  JOURNAL_SINCE,
  JOURNAL_UNITS,
  fetchJournal,
} from '../../../../src/api/live';
import { copyText, saveTextFile } from '../../../../src/lib/clip';
import { VirtualLines } from '../../../../src/screens/logs/VirtualLines';
import {
  countLevels,
  filterLogLines,
  linesToText,
  logFileName,
  toLogLines,
} from '../../../../src/screens/logs/logFilter';
import type { LogLine } from '../../../../src/screens/logs/logFilter';
import { useRuns } from '../../state/runs';
import { useStore } from '../../state/store';

interface Fetched {
  unit: string;
  at: Date;
  lines: LogLine[];
  fake: boolean;
  /** The connection it was read over. */
  link: number;
}

export function LogsPanel() {
  const connected = useStore((s) => s.sse.state === 'open' && s.conn?.state === 'connected');
  const link = useRuns((s) => s.epoch);
  const [unit, setUnit] = useState<string>(JOURNAL_UNITS[0].id);
  const [count, setCount] = useState<number>(300);
  const [since, setSince] = useState('');
  const [text, setText] = useState('');
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [fetched, setData] = useState<Fetched | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fetchNo, setFetchNo] = useState(0);
  const [note, setNote] = useState('');
  const data = fetched && fetched.link === link ? fetched : null;

  const shown = useMemo(
    () => (data ? filterLogLines(data.lines, { text, problemsOnly }) : []),
    [data, text, problemsOnly],
  );
  const levels = data ? countLevels(data.lines) : { error: 0, warn: 0 };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setNote('');
    const r = await fetchJournal({ unit, lines: count, since });
    setBusy(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    if (useRuns.getState().epoch !== link) return;
    setData({
      unit,
      at: new Date(),
      lines: toLogLines(r.lines ?? []),
      fake: r.fake === true,
      link,
    });
    setFetchNo((n) => n + 1);
  };

  return (
    <>
      <p className="muted">The robot&apos;s journal. Reading it changes nothing on the robot.</p>
      <form className="field" onSubmit={(e) => void submit(e)}>
        <label className="field">
          Service
          <select value={unit} onChange={(e) => setUnit(e.target.value)}>
            {JOURNAL_UNITS.map((u) => (
              <option key={u.id} value={u.id}>
                {u.label}
              </option>
            ))}
          </select>
        </label>
        <div className="row">
          <label className="field">
            Lines
            <select value={count} onChange={(e) => setCount(Number(e.target.value))}>
              {JOURNAL_LINES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Since
            <select value={since} onChange={(e) => setSince(e.target.value)}>
              {JOURNAL_SINCE.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn primary" disabled={!connected || busy}>
            {busy ? 'Fetching' : 'Fetch log'}
          </button>
        </div>
      </form>
      {!connected ? <p className="muted">Connect to the robot to read its log.</p> : null}
      {error ? (
        <p className="failure" role="alert">
          Could not read the log. {error}
        </p>
      ) : null}
      {data ? (
        <>
          <div className="row">
            <label className="field">
              Filter lines
              <input type="search" value={text} onChange={(e) => setText(e.target.value)} />
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={problemsOnly}
                onChange={(e) => setProblemsOnly(e.target.checked)}
              />
              Only warnings and errors
            </label>
          </div>
          <p role="status">
            {shown.length} of {data.lines.length} lines of {data.unit}
            {levels.error ? <strong className="tone-bad">, {levels.error} errors</strong> : null}
            {levels.warn ? (
              <strong className="tone-warn">, {levels.warn} warnings</strong>
            ) : null}.{' '}
            <span className="muted">
              Fetched at {data.at.toTimeString().slice(0, 8)}
              {data.fake ? ' (sample lines from the demo robot)' : ''}
            </span>
          </p>
          <div className="actions">
            <button
              type="button"
              className="btn"
              disabled={!shown.length}
              onClick={() =>
                void copyText(linesToText(shown)).then((ok) =>
                  setNote(ok ? `Copied ${shown.length} lines.` : 'Could not copy. Save instead.'),
                )
              }
            >
              Copy
            </button>
            <button
              type="button"
              className="btn"
              disabled={!shown.length}
              onClick={() => {
                saveTextFile(logFileName(data.unit, data.at), linesToText(shown));
                setNote(`Saved ${shown.length} lines.`);
              }}
            >
              Save as file
            </button>
            <span role="status">{note}</span>
          </div>
          {shown.length ? (
            <VirtualLines lines={shown} scrollKey={fetchNo} label={`Log lines of ${data.unit}`} />
          ) : (
            <p className="muted">
              {data.lines.length
                ? 'No lines match. Change the filter to see more.'
                : 'The robot returned no lines for this service and time. Try a longer time range.'}
            </p>
          )}
        </>
      ) : null}
    </>
  );
}
