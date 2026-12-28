import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useState } from 'react';
import { useDialogs } from '../state/dialogs';
import type { DialogRequest } from '../state/dialogs';

/** The buttons of a question. It is keyed by the question, so a tick never carries over. */
function ConfirmFoot({
  question,
  finish,
}: {
  question: Extract<DialogRequest, { kind: 'confirm' }>;
  finish: (ok: boolean) => void;
}) {
  const [ticked, setTicked] = useState(false);
  return (
    <>
      {question.check ? (
        <label className="dialog-check">
          <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
          {question.check}
        </label>
      ) : null}
      <footer className="dialog-foot">
        <button type="button" className="btn" onClick={() => finish(false)}>
          Cancel
        </button>
        <button
          type="button"
          className={'btn ' + (question.danger ? 'danger' : 'primary')}
          disabled={!!question.check && !ticked}
          onClick={() => finish(true)}
        >
          {question.confirmLabel}
        </button>
      </footer>
    </>
  );
}

/**
 * Shows the newest question or message. It is placed inside the area under the top bar (no
 * portal), so it cannot cover the E-stop. It is not "modal" to the browser, which keeps the
 * E-stop reachable by mouse, keyboard and screen reader; App makes the rest of the page inert.
 * Escape does not close it: Escape is the E-stop.
 */
export function Dialogs() {
  const stack = useDialogs((s) => s.stack);
  const close = useDialogs((s) => s.close);
  const top = stack[stack.length - 1];
  if (!top) return null;
  const finish = (ok: boolean) => {
    close(top);
    if (top.kind === 'confirm') top.resolve(ok);
    else top.resolve();
  };
  return (
    <div className="dialog-layer">
      <Dialog.Root key={top.uid} open modal={false} onOpenChange={(o) => !o && finish(false)}>
        <Dialog.Content
          className={'dialog' + (top.danger ? ' dialog-danger' : '')}
          aria-describedby={undefined}
          onEscapeKeyDown={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (top.from instanceof HTMLElement) top.from.focus();
          }}
        >
          <header className="dialog-head">
            <Dialog.Title className="dialog-title">{top.title}</Dialog.Title>
            <button
              type="button"
              className="btn icon"
              aria-label="Close"
              onClick={() => finish(false)}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </header>
          <div className="dialog-body">{top.body}</div>
          {top.kind === 'confirm' ? (
            <ConfirmFoot key={top.uid} question={top} finish={finish} />
          ) : (
            <footer className="dialog-foot">
              <button type="button" className="btn primary" onClick={() => finish(false)}>
                Close
              </button>
            </footer>
          )}
        </Dialog.Content>
      </Dialog.Root>
    </div>
  );
}
