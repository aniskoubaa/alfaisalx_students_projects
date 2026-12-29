/** Wi-Fi: where this computer and the robot are, the three ways to connect, and saved networks. */
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { routeWords } from '../../../../src/lib/connView';
import {
  currentWay,
  isProtectedWifi,
  robotMode,
  wifiFormState,
  wifiSecurity,
} from '../../../../src/lib/wifi';
import type { StepState } from '../../../../src/lib/wifi';
import { findRobot } from '../../state/actions';
import { nameOf, usePrefs } from '../../state/prefs';
import { useStore } from '../../state/store';
import {
  addWifi,
  closeJob,
  fillAddress,
  joinHotspot,
  loadLaptop,
  loadRobotWifi,
  loadWifi,
  openWifiSettings,
  removeWifi,
  useWifi,
} from '../../state/wifi';

const STEP_WORDS: Record<StepState, string> = {
  ok: 'Done',
  bad: 'Problem',
  run: 'Working',
  wait: 'Waiting for you',
  idle: 'Later',
  warn: 'Unknown',
};

const show = (v: unknown) => (v === null || v === undefined || v === '' ? 'unknown' : String(v));

function JobBox() {
  const job = useWifi((s) => s.shown);
  const view = useWifi((s) => s.jobView);
  const flag = useWifi((s) => s.jobFlag);
  const err = useWifi((s) => s.jobErr);
  if (!job || !view) return null;
  const jn = view.join ?? {};
  return (
    <section className="result route-list" aria-label="Adding a network" aria-live="polite">
      <div className="list-head">
        <h3>Adding “{job.ssid}” to the robot</h3>
        <button type="button" className="btn" onClick={closeJob}>
          Close
        </button>
      </div>
      <ol className="notes" aria-label="Progress">
        {view.steps.map((s, i) => (
          <li key={i}>
            {s.text}: <strong>{STEP_WORDS[s.state]}</strong>
          </li>
        ))}
      </ol>
      {view.result === 'joined' ? (
        <div className="done-note">
          <p>
            <strong>The robot joined {job.ssid}.</strong> Its address there:{' '}
            <code>{jn.ip || 'unknown'}</code>. Join this computer to it too, then use the address or
            search for the robot.
          </p>
          {jn.ip ? (
            <button
              type="button"
              className="btn primary"
              onClick={() => fillAddress(jn.ip as string)}
            >
              Use this address
            </button>
          ) : null}
        </div>
      ) : null}
      {view.result === 'failed' ? (
        <p className="failure" role="alert">
          <strong>The robot could not join {job.ssid}.</strong> {jn.reason || 'Unknown reason'}.{' '}
          {jn.fallback
            ? jn.fallback_ok === false
              ? `It tried to return to ${jn.fallback} but that did not work yet. It should reach it or its hotspot within about 1.5 minutes.`
              : `It is back on ${jn.fallback}.`
            : 'It stays on its previous network.'}
          {jn.removed
            ? ' The saved entry was removed, so you can try again with the right password.'
            : ''}
        </p>
      ) : null}
      {view.result === 'saved' ? (
        <p className="done-note">
          <strong>{job.ssid} is saved on the robot.</strong> It joins it by itself when it is in
          range and no better network is available.
        </p>
      ) : null}
      {view.result === 'expired' ? (
        <p className="failure" role="alert">
          <strong>The password handoff timed out.</strong> Nothing was saved. The robot password was
          not entered in time. Close this and start again.
        </p>
      ) : null}
      {!view.result && flag === 'lost' ? (
        <p className="stale">
          <strong>Studio lost the connection to the robot.</strong> This is expected when the robot
          changes network{err ? ` (${err})` : ''}. Join this computer to <strong>{job.ssid}</strong>
          , then connect. Studio then shows the result. If the join failed, the robot returns to its
          previous network within about 1.5 minutes.
        </p>
      ) : null}
      {!view.result && flag === 'timeout' ? (
        <p className="stale">
          <strong>No final answer yet.</strong> The robot may still be working. Reconnect to it
          later and Studio shows the result then.
        </p>
      ) : null}
    </section>
  );
}

function Places({ connected }: { connected: boolean }) {
  const laptop = useWifi((s) => s.laptop);
  const laptopErr = useWifi((s) => s.laptopErr);
  const info = useWifi((s) => s.robot);
  const robotErr = useWifi((s) => s.robotErr);
  const via = useStore((s) => s.conn?.via);
  const net = useStore((s) => s.status?.net);
  const w = laptop?.wifi ?? null;
  const wl = info?.wlan0 ?? {};
  const mode = robotMode(info, net?.wifi_mode);
  const dbm = wl.signal_dbm ?? net?.signal_dbm;
  return (
    <>
      <div className="list-head">
        <h3>This computer</h3>
        <button
          type="button"
          className="btn"
          aria-label="Refresh this computer's network info"
          onClick={() => void loadLaptop()}
        >
          Refresh
        </button>
      </div>
      {laptopErr ? (
        <p className="failure" role="alert">
          Could not read this computer&apos;s network info: {laptopErr}
        </p>
      ) : !laptop ? (
        <p role="status">Reading the network info.</p>
      ) : (
        <dl className="rows" aria-label="This computer's Wi-Fi">
          <div>
            <dt>Wi-Fi network</dt>
            <dd>{w?.ssid || 'Not on Wi-Fi'}</dd>
          </div>
          <div>
            <dt>Signal</dt>
            <dd>{w?.signal_pct != null ? `${w.signal_pct} %` : 'unknown'}</dd>
          </div>
          <div>
            <dt>State</dt>
            <dd>{show(w?.state)}</dd>
          </div>
          <div>
            <dt>System</dt>
            <dd>{show(laptop.os)}</dd>
          </div>
          <div>
            <dt>Cables (Ethernet)</dt>
            <dd>
              {(laptop.wired ?? []).length
                ? (laptop.wired ?? [])
                    .map((x) => [x.name, x.up ? 'up' : 'down', ...(x.ipv4 ?? [])].join(' '))
                    .join('; ')
                : 'None found.'}
            </dd>
          </div>
        </dl>
      )}
      <div className="list-head">
        <h3>The robot</h3>
        <button
          type="button"
          className="btn"
          aria-label="Refresh the robot's Wi-Fi info"
          disabled={!connected}
          onClick={() => void loadRobotWifi()}
        >
          Refresh
        </button>
      </div>
      {!connected ? (
        <p>Not connected yet. Connect by cable (C) or join its hotspot (A) first.</p>
      ) : (
        <>
          <dl className="rows" aria-label="The robot's Wi-Fi">
            <div>
              <dt>Wi-Fi mode</dt>
              <dd>
                {mode === 'ap'
                  ? 'Hotspot (its own Wi-Fi)'
                  : mode === 'client'
                    ? 'Joined a network'
                    : 'unknown'}
              </dd>
            </div>
            <div>
              <dt>Network</dt>
              <dd>{show(wl.ssid || net?.ssid)}</dd>
            </div>
            <div>
              <dt>Wi-Fi address</dt>
              <dd>{show(wl.ip || net?.addresses?.wlan0)}</dd>
            </div>
            <div>
              <dt>Signal</dt>
              <dd>{dbm != null ? `${dbm} dBm` : 'unknown'}</dd>
            </div>
            <div>
              <dt>Power save</dt>
              <dd>{show(wl.powersave || net?.powersave || net?.powersave_students)}</dd>
            </div>
            <div>
              <dt>Studio talks to it via</dt>
              <dd>{show(routeWords(via))}</dd>
            </div>
          </dl>
          {mode === 'ap' ? (
            <p className="muted">The robot found no saved network, so it made its own hotspot.</p>
          ) : null}
          {robotErr ? (
            <p className="failure" role="alert">
              Could not read the robot&apos;s Wi-Fi info: {robotErr}
            </p>
          ) : null}
        </>
      )}
    </>
  );
}

/** `pick` fills the name from the list of networks the robot can see; `n` makes a repeat count. */
function JoinForm({ connected, pick }: { connected: boolean; pick: { ssid: string; n: number } }) {
  const hotspot = usePrefs((s) => nameOf(s, 'hotspot_ssid'));
  const laptop = useWifi((s) => s.laptop);
  const info = useWifi((s) => s.robot);
  const lssid = laptop?.wifi?.ssid ?? '';
  /** null: the name box follows this computer's network. */
  const [typed, setTyped] = useState<string | null>(null);
  const [psk, setPsk] = useState('');
  const [now, setNow] = useState(false);
  const [seen, setSeen] = useState(pick.n);
  const [busy, setBusy] = useState(false);
  const pskBox = useRef<HTMLInputElement>(null);
  if (seen !== pick.n) {
    setSeen(pick.n);
    setTyped(pick.ssid);
  }
  useEffect(() => {
    if (pick.n) pskBox.current?.focus();
  }, [pick.n]);

  const ssid = typed ?? lssid;
  const f = wifiFormState({ ssid, psk, connected, hotspotSsid: hotspot, info });
  const names = [
    ...new Set([lssid, ...(info?.scan ?? []).map((x) => x.ssid)].filter((x): x is string => !!x)),
  ];
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (f.why || busy) return;
    setBusy(true);
    await addWifi({
      ssid: f.ssid,
      now,
      takePsk: () => {
        const value = psk;
        setPsk('');
        return value;
      },
    });
    setBusy(false);
  };
  return (
    <form className="field" onSubmit={(e) => void submit(e)}>
      <label className="field">
        Network name (SSID)
        <input
          list="wifi-names"
          maxLength={32}
          value={ssid}
          onChange={(e) => setTyped(e.target.value)}
        />
      </label>
      <datalist id="wifi-names">
        {names.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
      <span className="muted">
        This computer is on: {lssid || '(cannot tell)'}
        {lssid && laptop?.wifi?.ssid_guess ? ' (Windows network name, check it)' : ''}
      </span>
      {laptop?.wifi?.note ? <span className="muted">{laptop.wifi.note}</span> : null}
      {f.ssid ? (
        <span role="status" className={f.sec?.ok === false ? 'tone-warn' : 'muted'}>
          {f.sec
            ? f.sec.ok
              ? `Security: ${f.sec.label} (supported)`
              : f.sec.why
            : 'The robot did not list this network (hidden, out of range, or it cannot scan now), so its security cannot be checked.'}
        </span>
      ) : null}
      <label className="field">
        Wi-Fi password (8 to 63 characters, sent once, never saved by Studio)
        <input
          ref={pskBox}
          type="password"
          maxLength={64}
          autoComplete="new-password"
          value={psk}
          onChange={(e) => setPsk(e.target.value)}
        />
      </label>
      <label className="check">
        <input type="checkbox" checked={now} onChange={(e) => setNow(e.target.checked)} />
        Switch the robot to it now and test it (if it fails, the robot goes back to its current
        network)
      </label>
      <button type="submit" className="btn primary" disabled={!!f.why || busy}>
        {f.already
          ? `“${f.ssid}” is already saved on the robot`
          : f.ssid
            ? `Add “${f.ssid}” to the robot`
            : 'Add this Wi-Fi to the robot'}
      </button>
      {f.why ? <span className="muted">{f.why}</span> : null}
    </form>
  );
}

function Lists({ onUse }: { onUse: (ssid: string) => void }) {
  const hotspot = usePrefs((s) => nameOf(s, 'hotspot_ssid'));
  const info = useWifi((s) => s.robot);
  const saved = info?.saved ?? [];
  const scan = info?.scan ?? [];
  return (
    <>
      <h3>Saved networks on the robot</h3>
      <p className="muted">
        The robot joins the saved network with the highest priority that it can see. Its own hotspot
        and cable entries cannot be removed here.
      </p>
      {saved.length ? (
        <ul className="saved-maps" aria-label="Saved networks on the robot">
          {saved.map((x) => (
            <li key={x.name}>
              <strong>{x.name}</strong>
              <span className="muted">
                Network {show(x.ssid)}, priority {show(x.priority)}, auto-join{' '}
                {x.autoconnect == null ? 'unknown' : x.autoconnect ? 'yes' : 'no'}, power save{' '}
                {show(x.powersave)}
                {x.active ? ', active now' : ''}
              </span>
              <span className="actions">
                {isProtectedWifi(x.name, hotspot) ? (
                  <span className="muted">Protected</span>
                ) : (
                  <button
                    type="button"
                    className="btn"
                    aria-label={`Remove ${x.name} from the robot`}
                    onClick={() => void removeWifi(x)}
                  >
                    Remove
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">
          {info ? 'The robot has no saved networks.' : 'Connect to see its saved networks.'}
        </p>
      )}
      <h3>Networks the robot can see</h3>
      <p className="muted">
        {info?.scan_note ||
          (!info
            ? 'Connect to the robot to see what it can see.'
            : scan.length
              ? ''
              : 'No networks found.')}
      </p>
      <ul className="routes" aria-label="Networks the robot can see">
        {scan.map((x, i) => {
          const sec = wifiSecurity(x.security);
          return (
            <li key={`${x.ssid ?? ''}-${i}`}>
              <div>
                <strong>{show(x.ssid)}</strong>
                <span className="muted">
                  Signal {show(x.signal)}, channel {show(x.chan)}, {sec.label}
                  {sec.ok ? '' : ': not supported'}
                </span>
              </div>
              {x.ssid ? (
                <button
                  type="button"
                  className="btn"
                  disabled={!sec.ok}
                  title={sec.ok ? undefined : sec.why}
                  aria-label={`Use ${x.ssid} as the network to join`}
                  onClick={() => onUse(x.ssid as string)}
                >
                  Use
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}

export function WifiPanel() {
  const connected = useStore((s) => s.sse.state === 'open' && s.conn?.state === 'connected');
  const via = useStore((s) => s.conn?.via);
  const netMode = useStore((s) => s.status?.net?.wifi_mode);
  const hotspot = usePrefs((s) => nameOf(s, 'hotspot_ssid'));
  const addr = usePrefs((s) => nameOf(s, 'hotspot_addr'));
  const cable = usePrefs((s) => nameOf(s, 'cable_addr'));
  const host = usePrefs((s) => nameOf(s, 'robot_hostname'));
  const info = useWifi((s) => s.robot);
  const lssid = useWifi((s) => s.laptop?.wifi?.ssid);
  const [pick, setPick] = useState({ ssid: '', n: 0 });

  useEffect(() => {
    void loadWifi();
  }, [connected]);

  const way = currentWay({
    connected,
    via,
    mode: robotMode(info, netMode),
    laptopSsid: lssid,
    hotspotSsid: hotspot,
  });
  const here = (w: string) =>
    way === w ? <strong className="tone-ok"> You are here</strong> : null;

  return (
    <>
      <p>
        The robot and this computer must be on the same network to talk. There are three ways to do
        that.
      </p>
      <JobBox />
      <Places connected={connected} />

      <h3>A. The robot&apos;s own Wi-Fi (hotspot){here('A')}</h3>
      <p>
        Use this when there is no other network. If the robot cannot find a saved network, it makes
        its own Wi-Fi called <strong>{hotspot}</strong>. Join it on this computer (the password is
        in the TurtleBot 4 manual), then search for the robot and connect. It is at{' '}
        <code>{addr}</code>.
      </p>
      <div className="actions">
        <button type="button" className="btn" onClick={() => void joinHotspot(hotspot)}>
          Join {hotspot}
        </button>
        <button type="button" className="btn" onClick={() => void openWifiSettings()}>
          Open Wi-Fi settings
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            window.location.hash = '#/robot';
            void findRobot();
          }}
        >
          Search for the robot
        </button>
      </div>

      <h3>B. Join a Wi-Fi network{here('B')}</h3>
      <p>
        Best for daily work: robot and computer both join the same Wi-Fi. You teach the robot the
        network once, while connected (cable or hotspot). Works with a normal Wi-Fi password (WPA or
        WPA2 personal). Not supported: login web pages, username and password (802.1X /
        WPA2-Enterprise), open and WPA3-only networks.
      </p>
      <JoinForm connected={connected} pick={pick} />

      <h3>C. Ethernet cable{here('C')}</h3>
      <p>
        Always works and needs no settings. Plug the cable between this computer and the robot, wait
        a few seconds, then search for the robot and connect. The cable address is{' '}
        <code>{cable}</code>. A cable is also the way to set up option B the first time.
      </p>

      <Lists onUse={(ssid) => setPick((p) => ({ ssid, n: p.n + 1 }))} />

      <h3>Does not work? Try this</h3>
      <ul className="notes">
        <li>
          Robot not found on Wi-Fi: read its address on the robot&apos;s display and type it into
          the address box under Connection.
        </li>
        <li>
          <code>{host}.local</code> often fails on shared Wi-Fi, so Studio does not rely on it.
        </li>
        <li>After switching on, the robot can need about 2 minutes before it is on Wi-Fi.</li>
        <li>If the connection keeps dropping, check Power save above.</li>
        <li>No luck at all: use the Ethernet cable (option C).</li>
      </ul>
    </>
  );
}
