/** Questions and messages shown below the top bar, never over it. */
import type { ReactNode } from 'react';
import { create } from 'zustand';

export type DialogRequest = {
  uid?: number;
  /** What had the focus, to give it back afterwards. */
  from?: Element | null;
  title: string;
  body: ReactNode;
} & (
  | {
      kind: 'confirm';
      confirmLabel: string;
      danger?: boolean;
      /** A box that must be ticked before the answer can be yes. */
      check?: string;
      /** Where the focus goes after a yes, in place of what had it. */
      after?: () => HTMLElement | null;
      /** A third button: the answer is no, and then this runs. */
      other?: { label: string; run: () => void };
      resolve: (ok: boolean) => void;
    }
  | { kind: 'info'; key?: string; danger?: boolean; resolve: () => void }
);

interface DialogState {
  stack: DialogRequest[];
  open(d: DialogRequest): void;
  close(d: DialogRequest): void;
}

let uid = 0;

export const useDialogs = create<DialogState>()((set, get) => ({
  stack: [],
  open: (d) => {
    // A message with a key replaces an earlier one with the same key.
    const rest = get().stack.filter(
      (x) => !(d.kind === 'info' && x.kind === 'info' && d.key && x.key === d.key),
    );
    set({ stack: rest.concat({ ...d, uid: ++uid, from: document.activeElement }) });
  },
  close: (d) => set({ stack: get().stack.filter((x) => x !== d) }),
}));

export function confirm(opts: {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  check?: string;
  after?: () => HTMLElement | null;
  other?: { label: string; run: () => void };
  /** Takes the question back, unanswered: it closes and counts as no. */
  signal?: AbortSignal;
}): Promise<boolean> {
  return new Promise((resolve) => {
    useDialogs.getState().open({ kind: 'confirm', ...opts, resolve });
    opts.signal?.addEventListener('abort', () => {
      const { stack } = useDialogs.getState();
      useDialogs.setState({
        stack: stack.filter((d) => !(d.kind === 'confirm' && d.resolve === resolve)),
      });
      resolve(false);
    });
  });
}

export function inform(opts: {
  title: string;
  body: ReactNode;
  key?: string;
  danger?: boolean;
}): Promise<void> {
  return new Promise((resolve) => {
    useDialogs.getState().open({ kind: 'info', ...opts, resolve });
  });
}

/**
 * Answer "no" to every question still waiting. The E-stop calls this so that an open question
 * can never be answered "yes" afterwards.
 */
export function cancelPendingConfirms(): void {
  const { stack } = useDialogs.getState();
  for (const d of stack) if (d.kind === 'confirm') d.resolve(false);
  useDialogs.setState({ stack: stack.filter((d) => d.kind !== 'confirm') });
}
