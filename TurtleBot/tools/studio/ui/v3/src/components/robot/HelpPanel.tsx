/** Tools and help: terminal, key login, diagnostics, updates, VS Code, quitting and about. */
import { useState } from 'react';
import type { ReactNode } from 'react';
import { setupApi } from '../../../../src/api/setup';
import { copyText, saveTextFile } from '../../../../src/lib/clip';
import { isUpdatePage } from '../../../../src/lib/update';
import { oldHref } from '../../logic/tasks';
import { setupKeyLogin } from '../../state/actions';
import { openVsCode } from '../../state/editor';
import { usePrefs } from '../../state/prefs';
import { checkForUpdates, quitStudio, useSettings } from '../../state/settings';
import { useStore } from '../../state/store';

function Tool({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <>
      <h3>{title}</h3>
      <p className="muted">{text}</p>
      <div className="actions">{children}</div>
    </>
  );
}

function Diagnostics() {
  const [text, setText] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const show = async () => {
    setNote('Collecting.');
    const r = await setupApi.diagnostics();
    setText(r.ok ? r.text : null);
    setNote(r.ok ? '' : `Diagnostics: ${r.error}`);
  };
  return (
    <Tool
      title="Diagnostics"
      text="A short text about this app, this computer and the connection, to paste into a message when you ask for help. Passwords, keys and the session token are removed. Read it once before you send it."
    >
      <button type="button" className="btn" onClick={() => void show()}>
        Show diagnostics
      </button>
      {text !== null ? (
        <>
          <textarea
            aria-label="Diagnostics text"
            rows={8}
            readOnly
            spellCheck={false}
            value={text}
          />
          <button
            type="button"
            className="btn"
            onClick={() =>
              void copyText(text).then((ok) =>
                setNote(ok ? 'Diagnostics copied.' : 'Select the text and press Ctrl+C.'),
              )
            }
          >
            Copy
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              saveTextFile('studio-diagnostics.txt', text);
              setNote('Saved studio-diagnostics.txt.');
            }}
          >
            Save as file
          </button>
        </>
      ) : null}
      <span role="status">{note}</span>
    </Tool>
  );
}

function Updates() {
  const [words, setWords] = useState('');
  const page = useSettings((s) => s.update?.page);
  return (
    <Tool
      title="Updates"
      text="Asks GitHub whether a newer version of Studio exists (one small file; nothing about you is sent)."
    >
      <button
        type="button"
        className="btn"
        onClick={() => {
          setWords('Checking.');
          void checkForUpdates().then(setWords);
        }}
      >
        Check for updates
      </button>
      <span role="status">
        {words}{' '}
        {words.startsWith('Version') && isUpdatePage(page) ? (
          <a href={page} target="_blank" rel="noopener noreferrer">
            How to update
          </a>
        ) : null}
      </span>
    </Tool>
  );
}

function AppLog() {
  const lines = useStore((s) => s.applog);
  return (
    <>
      <div className="list-head">
        <h3>App log</h3>
        <button
          type="button"
          className="btn"
          disabled={!lines.length}
          onClick={() => useStore.setState({ applog: [] })}
        >
          Clear
        </button>
      </div>
      <pre className="output" role="log" tabIndex={0} aria-label="Application log">
        {lines.length
          ? lines
              .map((l) => `${new Date(l.at).toTimeString().slice(0, 8)} ${l.level} ${l.text}`)
              .join('\n')
          : 'Nothing has been reported yet.'}
      </pre>
    </>
  );
}

function About() {
  const hello = useStore((s) => s.hello);
  const version = usePrefs((s) => s.settings.version);
  const rows: Array<[string, unknown]> = [
    ['Studio version', typeof version === 'string' ? version : null],
    ...(hello
      ? ([
          ['Robot host', hello.hostname],
          [
            'Bridge',
            `${hello.bridge ?? ''} v${hello.version ?? '?'}${hello.fake ? ' (fake)' : ''}`,
          ],
          ['ROS', hello.ros ? hello.ros_distro || 'yes' : 'Not available'],
          ['RMW', hello.rmw],
          ['ROS domain', hello.domain],
          ['Python (robot)', hello.python],
          ['Bridge PID', hello.pid],
        ] as Array<[string, unknown]>)
      : ([['Robot', 'Not connected']] as Array<[string, unknown]>)),
  ];
  return (
    <>
      <h3>About</h3>
      <dl className="rows">
        {rows.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value === null || value === undefined ? 'unknown' : String(value)}</dd>
          </div>
        ))}
      </dl>
      <p className="muted">
        E-stop: Escape or Space (when not typing in a field). Studio runs only on this computer;
        nothing is installed on the robot.
      </p>
    </>
  );
}

export function HelpPanel() {
  const connected = useStore((s) => s.sse.state === 'open' && s.conn?.state === 'connected');
  const open = async () => {
    const r = await setupApi.openTerminal();
    const { notify } = useStore.getState();
    if (r.ok) notify('info', 'Terminal opened.');
    else notify('bad', `Terminal: ${r.error}`);
  };
  return (
    <>
      <Tool title="Terminal" text="Opens a normal terminal window logged in to the robot.">
        <button type="button" className="btn" onClick={() => void open()}>
          Open terminal
        </button>
      </Tool>
      <Tool
        title="Key login"
        text="Lets this app sign in without a password. A terminal window opens and asks for the robot password. Type the password there. This app never sees it."
      >
        <button type="button" className="btn" onClick={() => void setupKeyLogin()}>
          Set up key login
        </button>
      </Tool>
      <Diagnostics />
      <Updates />
      <Tool
        title="VS Code"
        text="Opens the robot's code folder in VS Code (Remote SSH). It may need one block added to your ssh config; you see it first."
      >
        <button
          type="button"
          className="btn"
          disabled={!connected}
          onClick={() => void openVsCode()}
        >
          Open in VS Code
        </button>
      </Tool>
      <Tool
        title="Setup wizard"
        text="Walks you through the first connection: ssh, robot address, robot identity, key and a test login. It is still in the current interface."
      >
        <a className="btn" href={oldHref('/tools')}>
          Open it in the current interface
        </a>
      </Tool>
      <Tool
        title="Quit"
        text="Closes Studio and its connection to the robot. Stop any robot program that is running first."
      >
        <button type="button" className="btn danger" onClick={() => void quitStudio()}>
          Quit Studio
        </button>
      </Tool>
      <AppLog />
      <About />
    </>
  );
}
