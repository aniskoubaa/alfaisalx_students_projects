/** "Where is my food": a read-only page for a phone on the same network. Off until switched on. */
import { useEffect, useState } from 'react';
import { api } from '../../../src/api';
import { copyText } from '../../../src/lib/clip';
import { useStore } from '../state/store';

interface Page {
  on: boolean;
  urls: string[];
}

export function PhonePage() {
  // Studio refuses the page while practising, so there is nothing to offer.
  const practice = useStore((s) => s.conn?.practice === true);
  return practice ? null : <PhoneSwitch />;
}

function PhoneSwitch() {
  const [page, setPage] = useState<Page | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  /** Studio holds the truth: no argument only asks. The switch moves when Studio has answered. */
  const ask = (on?: boolean) =>
    api()
      .phone(on)
      .then((r) => {
        setBusy(false);
        if (r.ok) {
          setPage({ on: r.on === true, urls: Array.isArray(r.urls) ? r.urls : [] });
          setError(null);
        } else {
          setError(r.error);
        }
      });

  useEffect(() => {
    void ask();
  }, []);

  const flip = (on: boolean) => {
    setBusy(true);
    setNote(null);
    void ask(on);
  };

  const copy = async (url: string) => {
    setNote((await copyText(url)) ? 'Link copied.' : 'Select the link and copy it.');
  };

  return (
    <section aria-label="Phone page">
      <h3>Phone page</h3>
      <div className="choice">
        <label>
          <input
            type="checkbox"
            role="switch"
            checked={page?.on ?? false}
            disabled={busy}
            onChange={(e) => flip(e.target.checked)}
          />
          Show &quot;Where is my food&quot; on a phone
        </label>
      </div>
      {error ? (
        <p className="stale" role="alert">
          {error}
        </p>
      ) : null}
      {page?.on ? (
        <>
          {page.urls.length ? (
            <ul aria-label="Phone page links">
              {page.urls.map((url) => (
                <li key={url}>
                  <code style={{ overflowWrap: 'anywhere' }}>{url}</code>{' '}
                  <button
                    type="button"
                    className="btn"
                    aria-label={'Copy link ' + url}
                    onClick={() => void copy(url)}
                  >
                    Copy link
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="stale">
              This computer has no network address. Connect it to a network, then switch the page off
              and on.
            </p>
          )}
          {note ? <p className="done-note">{note}</p> : null}
          <p className="muted">
            The phone must be on the same network as this computer. Windows may ask to allow Studio
            through the firewall. Anyone with the link can see whether a delivery is running. The
            page cannot control the robot. Switching it on again makes a new link.
          </p>
        </>
      ) : null}
    </section>
  );
}
