/** The setup wizard as a screen: six steps, each shown as done only when its answer said so. */
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { osOf } from '../../../../src/lib/wizard';
import type { OsName, StepId, StepState } from '../../../../src/lib/wizard';
import { nameOf, usePrefs } from '../../state/prefs';
import {
  checkIdentity,
  checkSsh,
  closeSetup,
  connectFromSetup,
  discoverRobot,
  enabled,
  makeKey,
  openKeyTerminal,
  openSetup,
  searchForRobot,
  setHost,
  setLabel,
  setSure,
  skipSetup,
  testLogin,
  trustRobot,
  applyAddress,
  useSetup,
} from '../../state/setup';
import { useStore } from '../../state/store';
import { showPanel } from '../Rail';

const SSH_HELP: Record<OsName, string> = {
  win: 'Open Settings, System, Optional features, add OpenSSH Client, then press Check again.',
  mac: 'ssh is built into macOS. If it is missing, run xcode-select --install in Terminal, then press Check again.',
  linux:
    "Install it with sudo apt install openssh-client (or your distribution's package manager), then press Check again.",
};

const WORDS: Record<StepState, [string, string]> = {
  ok: ['Done', 'tone-ok'],
  bad: ['Problem', 'tone-bad'],
  run: ['Working', 'tone-warn'],
  wait: ['Waiting for you', 'tone-warn'],
  idle: ['To do', 'muted'],
};

function Step({ n, title, children }: { n: StepId; title: string; children: ReactNode }) {
  const w = useSetup((s) => s.w);
  const [word, tone] = WORDS[w.st[n]];
  const msg = w.msg[n];
  const on = enabled(w, n);
  return (
    <li className="wiz-step" aria-label={`Step ${n}: ${title}`}>
      <div className="list-head">
        <h3>
          {n}. {title}
        </h3>
        <span className={tone} data-testid={`step-${n}`}>
          {word}
        </span>
      </div>
      {children}
      {msg ? (
        <p
          className={w.st[n] === 'bad' ? 'failure' : w.st[n] === 'ok' ? 'muted' : 'stale'}
          role={w.st[n] === 'bad' ? 'alert' : 'status'}
        >
          {msg}
        </p>
      ) : null}
      {on ? null : <p className="muted">Finish the steps before this one first.</p>}
    </li>
  );
}

function Act({
  n,
  run,
  primary,
  off,
  children,
}: {
  n: StepId;
  run: () => Promise<void>;
  primary?: boolean;
  off?: boolean;
  children: ReactNode;
}) {
  const w = useSetup((s) => s.w);
  return (
    <button
      type="button"
      className={primary ? 'btn primary' : 'btn'}
      disabled={!enabled(w, n) || w.busy || off}
      onClick={() => void run()}
    >
      {children}
    </button>
  );
}

export function SetupPanel() {
  const w = useSetup((s) => s.w);
  const candidates = useStore((s) => s.candidates);
  const search = useStore((s) => s.search);
  const hostname = usePrefs((p) => nameOf(p, 'robot_hostname'));
  useEffect(() => {
    openSetup();
    showPanel();
  }, []);

  const s = w.setup;
  const retry = (n: StepId, label: string) => (w.st[n] === 'bad' ? 'Retry' : label);
  const sc = w.scan;
  const key = w.key;

  return (
    <>
      <p className="muted">
        Six steps to your first connection. You can stop at any time and come back under Robot,
        Setup.
      </p>
      <div className="actions">
        <button type="button" className="btn" onClick={() => void skipSetup()}>
          Skip setup
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            closeSetup();
            window.location.hash = '#/robot';
          }}
        >
          Close
        </button>
      </div>
      <ol className="wiz">
        <Step n={1} title="Check that ssh is installed">
          {!s ? (
            <p className="muted">{w.busy ? 'Checking.' : 'Not checked.'}</p>
          ) : s.ssh?.found ? (
            <p>
              OpenSSH found: <span className="mono">{s.ssh.version || s.ssh.path || 'yes'}</span>
            </p>
          ) : (
            <p>
              <strong>ssh was not found on this computer.</strong>{' '}
              {SSH_HELP[osOf(s, navigator.platform)]}
            </p>
          )}
          {s?.ssh?.found && s.keygen && !s.keygen.found ? (
            <p className="stale">ssh-keygen was not found, so step 4 cannot create a key.</p>
          ) : null}
          {s?.ssh?.found && s.keyscan && !s.keyscan.found ? (
            <p className="stale">
              ssh-keyscan was not found, so step 3 cannot read the robot&apos;s identity.
            </p>
          ) : null}
          <div className="actions">
            <Act n={1} run={checkSsh}>
              {retry(1, 'Check again')}
            </Act>
          </div>
        </Step>

        <Step n={2} title="Find the robot">
          <label htmlFor="setup-address">Address of the robot</label>
          <input
            id="setup-address"
            className="mono"
            value={w.host}
            disabled={w.busy}
            autoComplete="off"
            spellCheck={false}
            placeholder={`IP address or name, for example ${hostname}.local`}
            onChange={(e) => setHost(e.target.value)}
          />
          <div className="actions">
            <Act n={2} run={discoverRobot}>
              Discover
            </Act>
            <Act n={2} run={searchForRobot}>
              Search the whole network
            </Act>
            <Act n={2} run={applyAddress} primary off={!w.host.trim() || /\s/.test(w.host.trim())}>
              Use this address
            </Act>
          </div>
          {search ? (
            <p role="status">
              Checking addresses{search.total ? `: ${search.done} of ${search.total}` : ''}.
            </p>
          ) : null}
          {candidates.length ? (
            <ul className="candidates" aria-label="Robots found">
              {candidates.map((c) => (
                <li key={c.host}>
                  <span>
                    <span className="mono">{c.host}</span>
                    {c.identity === 'confirmed'
                      ? ' Your robot (identity confirmed)'
                      : c.label
                        ? ' ' + c.label
                        : ''}
                    {c.reachable ? ', reachable' : ', no answer'}
                  </span>
                  <button
                    type="button"
                    className="btn"
                    disabled={w.busy}
                    aria-label={`Use ${c.host}`}
                    onClick={() => {
                      setHost(c.host);
                      void applyAddress();
                    }}
                  >
                    Use
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <p className="muted">
            Search the whole network checks every address on this computer&apos;s network for your
            robot (about 15 s). Or read the address on the robot&apos;s screen and type it.
          </p>
        </Step>

        <Step n={3} title="Check the robot's identity">
          <p>
            Studio asks the robot for its identity key (fingerprint) so you know you are talking to
            the right robot.
          </p>
          {sc && sc.trusted ? (
            <p>
              Known robot{sc.label ? `: ${sc.label}` : ''}. Fingerprint{' '}
              <span className="mono">{sc.fingerprint}</span>
            </p>
          ) : sc ? (
            <>
              <p>Fingerprint reported by {w.hostUsed}:</p>
              <p className="mono">{sc.fingerprint}</p>
              <p>
                Compare it with the robot. On the robot (display and keyboard, or another trusted
                terminal) run <code>ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code>. The
                fingerprints must be identical.
              </p>
              <label className="dialog-check">
                <input
                  type="checkbox"
                  checked={w.sure}
                  onChange={(e) => setSure(e.target.checked)}
                />
                I compared them and they are the same
              </label>
              <label htmlFor="setup-label">Name for this robot</label>
              <input
                id="setup-label"
                value={w.label}
                placeholder="for example Robot 1"
                onChange={(e) => setLabel(e.target.value)}
              />
            </>
          ) : null}
          <div className="actions">
            <Act n={3} run={checkIdentity}>
              {retry(3, sc ? 'Check again' : 'Check robot identity')}
            </Act>
            {sc && !sc.trusted ? (
              <Act n={3} run={trustRobot} primary off={!w.sure}>
                Trust this robot
              </Act>
            ) : null}
          </div>
        </Step>

        <Step n={4} title="Create this computer's key">
          {key?.path ? (
            <>
              <p>
                Key file: <span className="mono">{key.path}</span>
              </p>
              {key.fingerprint ? (
                <p>
                  Fingerprint: <span className="mono">{key.fingerprint}</span>
                </p>
              ) : null}
            </>
          ) : (
            <p>Studio makes a key pair for this computer. The private part never leaves it.</p>
          )}
          <div className="actions">
            <Act n={4} run={makeKey}>
              {retry(4, key?.path ? 'Create again' : 'Create key')}
            </Act>
          </div>
        </Step>

        <Step n={5} title="Allow key login">
          <p>
            A terminal window opens and asks for the <strong>robot password</strong> once. Type it{' '}
            <strong>in that window</strong>. Studio never sees it. Afterwards logging in needs no
            password.
          </p>
          <div className="actions">
            <Act n={5} run={openKeyTerminal}>
              {retry(5, 'Open terminal')}
            </Act>
          </div>
        </Step>

        <Step n={6} title="Test the login">
          {w.hostname ? (
            <p>
              Logged in to <strong>{w.hostname}</strong>.
            </p>
          ) : (
            <p>Studio logs in with the key (no password) and reads the robot&apos;s name.</p>
          )}
          <div className="actions">
            <Act n={6} run={testLogin}>
              {retry(6, 'Test login')}
            </Act>
            {w.st[6] === 'ok' ? (
              <Act n={6} run={connectFromSetup} primary>
                Connect
              </Act>
            ) : null}
          </div>
        </Step>
      </ol>
    </>
  );
}
