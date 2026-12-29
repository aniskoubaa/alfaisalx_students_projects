import { Moon, Sun } from 'lucide-react';
import { useState } from 'react';
import { unreadCount } from '../../../src/screens/events/alerts';
import { connectionReport } from '../logic/connection';
import { isLive, UNKNOWN, vitals } from '../logic/robot';
import { readTheme, saveTheme } from '../logic/theme';
import { useNow } from '../logic/useNow';
import { useSeen } from '../state/alerts';
import { askDisconnect } from '../state/disconnect';
import { useStore } from '../state/store';
import { EStopButton } from './EStop';

export function TopBar() {
  const s = useStore();
  const now = useNow(500);
  const [theme, setTheme] = useState(readTheme);
  const live = isLive(s, now);
  const report = connectionReport({ ...s, live });
  const v = vitals(s, now);
  const connected = s.sse.state === 'open' && s.conn?.state === 'connected';
  const name = (connected && (s.hello?.hostname || s.conn?.host)) || UNKNOWN;
  const other = theme === 'dark' ? 'light' : 'dark';
  const seen = useSeen((x) => x.seen);
  const loaded = useSeen((x) => x.loaded);
  // Info is not counted, as in the current interface.
  const unread = seen === null ? 0 : unreadCount(s.alerts, seen);

  return (
    <header className="topbar">
      <div className="topbar-info">
        <h1>TurtleBot Studio</h1>
        {s.conn?.practice ? (
          <p className="practice" data-testid="practice">
            <strong>Practice: simulated robot</strong>
            <button type="button" className="btn" onClick={() => void askDisconnect()}>
              Leave practice
            </button>
          </p>
        ) : null}
        <dl className="facts">
          <div>
            <dt>Robot</dt>
            <dd data-testid="robot-name">
              {name}
              {connected && s.hello?.fake ? ' (simulated)' : ''}
            </dd>
          </div>
          <div>
            <dt>Connection</dt>
            <dd className={'tone-' + report.tone}>
              <span role="status">
                <a href="#/robot">{report.label}</a>
              </span>
            </dd>
          </div>
          <div>
            <dt>Battery</dt>
            <dd data-testid="battery" className={v.batteryLow ? 'tone-warn' : undefined}>
              {v.battery}
              {v.batteryLow ? ' (low)' : ''}
            </dd>
          </div>
          <div>
            <dt>Dock</dt>
            <dd data-testid="dock">{v.dock}</dd>
          </div>
          <div>
            <dt>Alerts</dt>
            <dd data-testid="alerts" className={unread ? 'tone-warn' : undefined}>
              <a href="#/robot/alerts">
                {unread ? `${unread} new` : loaded ? 'none new' : UNKNOWN}
              </a>
            </dd>
          </div>
        </dl>
        <button
          type="button"
          className="btn icon theme"
          aria-label={`Use the ${other} theme`}
          title={`Use the ${other} theme`}
          onClick={() => {
            saveTheme(other);
            setTheme(other);
          }}
        >
          {theme === 'dark' ? (
            <Sun size={18} aria-hidden="true" />
          ) : (
            <Moon size={18} aria-hidden="true" />
          )}
        </button>
      </div>
      <EStopButton />
    </header>
  );
}
