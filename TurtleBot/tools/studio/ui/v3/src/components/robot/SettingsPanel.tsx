/** Studio's settings, driving limits and the robots it trusts. */
import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { api } from '../../../../src/api';
import type { TrustedEntry } from '../../../../src/api/setup-types';
import { classicHref } from '../../../../src/lib/classic';
import { LIMIT_FLOORS, defaultFor, limitError } from '../../../../src/lib/settingsForm';
import type { SettingsForm } from '../../../../src/lib/settingsForm';
import { loadSettings } from '../../state/actions';
import { usePrefs } from '../../state/prefs';
import {
  discardSettings,
  editLimits,
  editSettings,
  formOf,
  limitsText,
  loadDrivingLimits,
  saveAll,
  settingsUnsaved,
  trustBuiltInAgain,
  trustPasted,
  trustedLabel,
  untrustRobot,
  useSettings,
} from '../../state/settings';

type TextField = {
  [K in keyof SettingsForm]: SettingsForm[K] extends string ? K : never;
}[keyof SettingsForm];

const TEXTS: Array<[TextField, string, string?]> = [
  ['robot_hostname', 'Robot host name'],
  ['robot_user', 'Robot user'],
  ['hotspot_ssid', 'Robot hotspot name'],
  ['hotspot_addr', 'Robot hotspot address'],
  ['cable_addr', 'Robot cable address'],
  ['last_host', 'Last robot address', 'Set by Connect'],
  ['key_path', 'SSH key file', 'Default key'],
  ['local_dir', 'Local folder', 'Not set'],
  ['remote_dir', 'Robot folder', '~/robot_code'],
];

function Check({
  field,
  form,
  children,
}: {
  field: 'auto_reconnect' | 'update_check' | 'classic_ui';
  form: SettingsForm;
  children: ReactNode;
}) {
  return (
    <label className="check">
      <input
        type="checkbox"
        checked={form[field]}
        onChange={(e) => editSettings({ [field]: e.target.checked })}
      />
      <span>{children}</span>
    </label>
  );
}

function Form() {
  const s = useSettings();
  const settings = usePrefs((p) => p.settings);
  const defaults = usePrefs((p) => p.defaults);
  const { form } = formOf(s, { settings, defaults });
  const lim = limitsText(s);
  const errors = {
    linear: s.limSaved ? limitError('linear', lim.linear, s.caps) : '',
    angular: s.limSaved ? limitError('angular', lim.angular, s.caps) : '',
  };
  const invalid = !!(errors.linear || errors.angular);
  const dirty = settingsUnsaved(s);
  const [browseError, setBrowseError] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (dirty && !invalid) void saveAll();
  };
  return (
    <form className="field" onSubmit={submit}>
      {TEXTS.map(([key, label, placeholder]) => (
        <label className="field" key={key}>
          {label}
          <input
            value={form[key]}
            placeholder={placeholder ?? defaultFor(defaults, key)}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => editSettings({ [key]: e.target.value })}
          />
        </label>
      ))}
      <div className="actions">
        <button
          type="button"
          className="btn"
          onClick={() => {
            setBrowseError('');
            void api()
              .browseFolder(form.local_dir)
              .then((r) => {
                if (!r.ok) setBrowseError(`The folder window could not be opened. ${r.error}`);
                else if (r.path) editSettings({ local_dir: r.path });
              });
          }}
        >
          Browse for the local folder
        </button>
      </div>
      {browseError ? (
        <span className="failure" role="alert">
          {browseError}
        </span>
      ) : null}
      <label className="field">
        Extra programs that move the robot (one file name per line)
        <textarea
          rows={3}
          spellCheck={false}
          value={form.motion_files}
          onChange={(e) => editSettings({ motion_files: e.target.value })}
        />
      </label>

      <h3>How Studio behaves</h3>
      <label className="field">
        How Studio opens (takes effect the next time Studio starts)
        <select
          value={form.window_mode}
          onChange={(e) =>
            editSettings({ window_mode: e.target.value === 'browser' ? 'browser' : 'app' })
          }
        >
          <option value="app">Its own window (Edge or Chrome)</option>
          <option value="browser">A tab in my web browser</option>
        </select>
      </label>
      <Check field="auto_reconnect" form={form}>
        Reconnect by myself when the connection drops (never restarts programs or releases the
        e-stop)
      </Check>
      <Check field="update_check" form={form}>
        Tell me when a new version of Studio is out (checked at most once a day)
      </Check>
      <Check field="classic_ui" form={form}>
        Use the classic interface the next time Studio starts
      </Check>
      <p className="muted">
        Studio 1.3&apos;s interface stays as a fallback. You can{' '}
        <a href={classicHref('/classic/')}>open the classic interface now</a> without changing the
        setting.
      </p>

      <h3>Driving limits</h3>
      <p className="muted">
        The top speeds for driving by joystick or keys. Studio never goes above {s.caps.linear} m/s
        and {s.caps.angular} rad/s, whatever is typed here.
      </p>
      {s.limError ? (
        <p className="failure" role="alert">
          Could not read the driving limits: {s.limError}
        </p>
      ) : null}
      {(['linear', 'angular'] as const).map((kind) => (
        <label className="field" key={kind}>
          {kind === 'linear' ? 'Top forward speed (m/s)' : 'Top turning speed (rad/s)'}, from{' '}
          {LIMIT_FLOORS[kind]} to {s.caps[kind]}
          <input
            inputMode="decimal"
            disabled={!s.limSaved}
            aria-invalid={!!errors[kind]}
            value={lim[kind]}
            onChange={(e) => editLimits({ [kind]: e.target.value })}
          />
          {errors[kind] ? <span className="tone-warn">{errors[kind]}</span> : null}
        </label>
      ))}

      <div className="actions">
        <button type="submit" className="btn primary" disabled={!dirty || invalid || s.saving}>
          Save settings
        </button>
        <button
          type="button"
          className="btn"
          disabled={!dirty || s.saving}
          onClick={discardSettings}
        >
          Discard changes
        </button>
      </div>
      <p className="muted" role="status">
        {dirty ? 'You have unsaved changes.' : 'No changes to save.'}
      </p>
      {s.saveError ? (
        <p className="failure" role="alert">
          {s.saveError}
        </p>
      ) : null}
    </form>
  );
}

function Trusted() {
  const trusted = usePrefs((p) => p.trusted) as TrustedEntry[];
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  return (
    <>
      <h3>Trusted robots</h3>
      <p className="muted">
        Studio only talks to robots whose identity (fingerprint) is in this list. The built-in key
        is the lab&apos;s own TurtleBot.
      </p>
      {trusted.length ? (
        <ul className="saved-maps" aria-label="Trusted robots">
          {trusted.map((t, i) => (
            <li key={t.key ?? i}>
              <strong>
                {trustedLabel(t)}
                {t.builtin ? ' (built in)' : ''}
                {t.builtin && t.enabled === false ? ', switched off' : ''}
              </strong>
              <span className="muted">{t.fingerprint ?? 'no fingerprint'}</span>
              <span className="actions">
                {t.builtin && t.enabled === false ? (
                  <button type="button" className="btn" onClick={() => void trustBuiltInAgain()}>
                    Trust again
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn"
                    aria-label={`Remove ${trustedLabel(t)} from the trusted robots`}
                    onClick={() => void untrustRobot(t)}
                  >
                    Remove
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No trusted robot yet. Use the setup wizard or paste a key below.</p>
      )}
      <details>
        <summary>Add a robot by pasting its key</summary>
        <form
          className="field"
          onSubmit={(e) => {
            e.preventDefault();
            void trustPasted(key, label).then((ok) => {
              if (ok) {
                setKey('');
                setLabel('');
              }
            });
          }}
        >
          <label className="field">
            Label (for example Robot 2)
            <input value={label} onChange={(e) => setLabel(e.target.value)} />
          </label>
          <label className="field">
            Robot host key line
            <textarea
              rows={3}
              spellCheck={false}
              placeholder="ssh-ed25519 AAAA..."
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
          <span className="muted">
            Only for a TurtleBot you own. A wrong key lets someone else pose as the robot. Compare
            the fingerprint first.
          </span>
          <button type="submit" className="btn" disabled={!key.trim()}>
            Trust this key
          </button>
        </form>
      </details>
    </>
  );
}

export function SettingsPanel() {
  const loaded = usePrefs((p) => p.beginner !== null);
  useEffect(() => {
    void loadSettings();
    void loadDrivingLimits();
  }, []);
  if (!loaded) {
    return <p role="status">Loading the settings. If this stays, check that Studio is running.</p>;
  }
  return (
    <>
      <Form />
      <Trusted />
    </>
  );
}
