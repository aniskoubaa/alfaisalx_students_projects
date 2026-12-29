/** Build a map by driving, save it, and manage the maps saved on the robot. */
import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import type { MapEntry } from '../../../../src/api';
import { downloadMap, fetchPreview } from '../../../../src/features/mapping/api';
import {
  allowedActions,
  filesSummary,
  formatAge,
  formatBytes,
  formatSaved,
  knownCellsSummary,
  mapSizeText,
  resolutionText,
  sizeOfEntry,
  stateWord,
  suggestName,
  validMapName,
} from '../../../../src/features/mapping/model';
import { countKnown } from '../../../../src/features/mapping/store';
import { useMap } from '../../map/store';
import type { LivePicture } from '../../map/store';
import {
  currentInfo,
  readMapping,
  reloadMaps,
  remove,
  rename,
  reset,
  save,
  start,
  stop,
  useMapping,
} from '../../state/mapping';
import { useRuns } from '../../state/runs';
import { useStore } from '../../state/store';
import { DrivePanel } from '../drive/DrivePanel';

const NAME_HINT = 'Letters, digits, hyphens and underscores. Up to 48 characters.';

/** How much of the live map is known, counted from its picture. */
function knownCells(p: LivePicture): number | null {
  const c = document.createElement('canvas');
  c.width = p.width;
  c.height = p.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(p.source, 0, 0);
  return countKnown(ctx.getImageData(0, 0, p.width, p.height).data);
}

function MapSize() {
  const picture = useMap((s) => s.picture);
  const known = useMemo(() => {
    try {
      return picture ? knownCells(picture) : null;
    } catch {
      return null;
    }
  }, [picture]);
  if (!picture) return null;
  return (
    <p className="muted" data-testid="map-info">
      {known === null
        ? `Map size ${mapSizeText(picture)}.`
        : knownCellsSummary(known, picture.width * picture.height, picture.resolution, picture)}
    </p>
  );
}

/** A name typed in the panel: a new map's, or another name for a saved one. */
function NameForm({
  label,
  first,
  confirmLabel,
  disabled,
  taken = [],
  onSubmit,
  onCancel,
}: {
  label: string;
  first: string;
  confirmLabel: string;
  disabled: boolean;
  taken?: string[];
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(first);
  const check = validMapName(name);
  const problem = !check.ok
    ? check.message
    : taken.includes(name)
      ? `A map named ${name} already exists.`
      : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!problem && !disabled) onSubmit(name);
  };
  return (
    <form className="field" onSubmit={submit}>
      <label className="field">
        {label}
        <input
          value={name}
          maxLength={64}
          autoComplete="off"
          spellCheck={false}
          autoFocus
          aria-invalid={!!problem}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <span className={problem ? 'tone-warn' : 'muted'}>{problem ?? NAME_HINT}</span>
      <span className="actions">
        <button type="submit" className="btn primary" disabled={!!problem || disabled}>
          {confirmLabel}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
      </span>
    </form>
  );
}

function Controls({ connected }: { connected: boolean }) {
  const info = useMapping((s) => currentInfo(s));
  const pending = useMapping((s) => s.pending);
  const problem = useMapping((s) => s.problem);
  const [naming, setNaming] = useState<string | null>(null);
  const allowed = allowedActions(info, connected);
  const off = pending !== null;
  // The mapping run ended or the link was lost: the name box belongs to the old one.
  if (naming !== null && !allowed.save.enabled && !off && info?.state !== 'saving') setNaming(null);

  return (
    <>
      <p className="drive-state" role="status" data-testid="mapping-state">
        {connected ? stateWord(info) : 'Not connected to the robot.'}
      </p>
      {!connected ? (
        <p>
          <a href="#/robot">Connect under Robot</a> to build or manage maps.
        </p>
      ) : null}
      <div className="actions" role="group" aria-label="Mapping actions">
        <button
          type="button"
          className="btn primary"
          disabled={!allowed.start.enabled || off}
          title={allowed.start.reason || undefined}
          onClick={() => void start()}
        >
          Start mapping
        </button>
        <button
          type="button"
          className="btn"
          disabled={!allowed.save.enabled || off}
          title={allowed.save.reason || undefined}
          onClick={() => setNaming(suggestName())}
        >
          Save map
        </button>
        <button
          type="button"
          className="btn"
          disabled={!allowed.stop.enabled || off}
          title={allowed.stop.reason || undefined}
          onClick={() => void stop()}
        >
          Stop mapping
        </button>
        {info?.state === 'error' ? (
          <button type="button" className="btn" disabled={off} onClick={() => void reset()}>
            Clear error
          </button>
        ) : null}
      </div>
      {naming !== null ? (
        <NameForm
          label="Map name"
          first={naming}
          confirmLabel="Save under this name"
          disabled={off || !allowed.save.enabled}
          onSubmit={(name) => void save(name).then((ok) => ok && setNaming(null))}
          onCancel={() => setNaming(null)}
        />
      ) : null}
      {info?.state === 'idle' && !allowed.start.enabled ? (
        <p className="muted">{allowed.start.reason}</p>
      ) : null}
      {problem ? (
        <p className="failure" role="alert">
          {problem}
        </p>
      ) : null}
      {info?.last_error ? (
        <p className="stale" role="alert" data-testid="mapping-error">
          Last error: {info.last_error}
        </p>
      ) : null}
      {info?.last_saved ? (
        <p className="muted" data-testid="mapping-saved">
          Last saved map: {info.last_saved.name} ({formatAge(info.last_saved.t)}).
        </p>
      ) : null}
      {info?.unsaved && info.state === 'mapping' ? (
        <p className="tone-warn">This map is not saved yet.</p>
      ) : null}
      {connected ? <MapSize /> : null}
    </>
  );
}

function Preview({ name }: { name: string }) {
  const [shown, setShown] = useState<{ url?: string; error?: string }>({});
  useEffect(() => {
    let alive = true;
    let made: string | undefined;
    void fetchPreview(name).then((r) => {
      if (!alive) return;
      if (!r.ok) setShown({ error: r.error });
      else if (typeof URL.createObjectURL !== 'function') {
        setShown({ error: 'This window cannot show the picture.' });
      } else {
        made = URL.createObjectURL(r.blob);
        setShown({ url: made });
      }
    });
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL?.(made);
    };
  }, [name]);
  if (shown.url) {
    return <img className="map-preview" src={shown.url} alt={`Preview of the map ${name}`} />;
  }
  return (
    <p className="muted" role="status">
      {shown.error ? `No preview for ${name}. ${shown.error}` : `Loading the preview of ${name}.`}
    </p>
  );
}

function SavedMap({ entry: m, taken }: { entry: MapEntry; taken: string[] }) {
  const changing = useMapping((s) => s.changing !== null);
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [download, setDownload] = useState<{ busy?: boolean; error?: string }>({});
  return (
    <li data-testid={`map-row-${m.name}`}>
      <strong>{m.name}</strong>
      <span className="muted">
        {sizeOfEntry(m)}, {resolutionText(m.resolution)}, saved {formatSaved(m.mtime)},{' '}
        {filesSummary(m.files)}, {formatBytes(m.bytes)}
      </span>
      <span className="actions">
        <button
          type="button"
          className="btn"
          aria-pressed={open}
          aria-label={`Show the preview of ${m.name}`}
          onClick={() => setOpen(!open)}
        >
          Preview
        </button>
        <button
          type="button"
          className="btn"
          aria-label={`Rename ${m.name}`}
          disabled={changing}
          onClick={() => setRenaming(!renaming)}
        >
          Rename
        </button>
        <button
          type="button"
          className="btn"
          aria-label={`Download ${m.name}`}
          disabled={download.busy}
          onClick={() => {
            setDownload({ busy: true });
            void downloadMap(m.name).then((r) => setDownload(r.ok ? {} : { error: r.error }));
          }}
        >
          Download
        </button>
        <button
          type="button"
          className="btn"
          aria-label={`Delete ${m.name}`}
          disabled={changing}
          onClick={() => void remove(m.name)}
        >
          Delete
        </button>
      </span>
      {renaming ? (
        <NameForm
          label={`New name for ${m.name}`}
          first={m.name}
          confirmLabel="Rename map"
          disabled={changing}
          taken={taken.filter((n) => n !== m.name)}
          onSubmit={(name) => {
            if (name === m.name) setRenaming(false);
            else void rename(m.name, name).then((ok) => ok && setRenaming(false));
          }}
          onCancel={() => setRenaming(false)}
        />
      ) : null}
      {download.error ? (
        <span className="failure" role="alert">
          Could not download {m.name}. {download.error}
        </span>
      ) : null}
      {open ? <Preview name={m.name} /> : null}
    </li>
  );
}

function Library() {
  const link = useRuns((s) => s.epoch);
  const maps = useMapping((s) => (s.mapsLink === link ? s.maps : null));
  const error = useMapping((s) => (s.mapsLink === link ? s.mapsError : null));
  return (
    <section className="route-list" aria-labelledby="maps-title">
      <div className="list-head">
        <h3 id="maps-title">Saved maps</h3>
        <button type="button" className="btn" onClick={() => void reloadMaps()}>
          Refresh
        </button>
      </div>
      {error ? (
        <p className="failure" role="alert">
          Could not read the saved maps. {error}
        </p>
      ) : maps === null ? (
        <p role="status">Reading the saved maps.</p>
      ) : maps.length === 0 ? (
        <p className="muted">
          No saved maps yet. Start mapping, drive around, then save the map to see it here.
        </p>
      ) : (
        <ul className="saved-maps" aria-label="Saved maps">
          {maps.map((m) => (
            <SavedMap key={m.name} entry={m} taken={maps.map((x) => x.name)} />
          ))}
        </ul>
      )}
    </section>
  );
}

export function MapsPanel() {
  const connected = useStore((s) => s.sse.state === 'open' && s.conn?.state === 'connected');
  const link = useRuns((s) => s.epoch);

  useEffect(() => {
    if (!connected) return;
    void readMapping();
    void reloadMaps();
  }, [connected, link]);

  return (
    <>
      <Controls connected={connected} />
      {connected ? <Library /> : null}
      <h3>Drive while mapping</h3>
      <DrivePanel />
    </>
  );
}
