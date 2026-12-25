import { create } from 'zustand';
import type {
  HttpCapture,
  HttpCheck,
  KnownCapture,
  KnownCheck
} from '@ext/http/shared/collection.types';
import type { ScriptPhase } from '@ext/http/shared/scripts/script.types';

/** Checks and captures for a request, next to those it has. */
export interface ChecksDraft {
  kind: 'checks';
  requestName: string;
  checks: readonly KnownCheck[];
  captures: readonly KnownCapture[];
  present: { checks: readonly HttpCheck[]; captures: readonly HttpCapture[] };
}

export interface ScriptDraft {
  kind: 'script';
  requestName: string;
  phase: ScriptPhase;
  text: string;
  /** The script it would replace. */
  replaced?: string;
}

export type Draft = ChecksDraft | ScriptDraft;

/** Something the assistant proposes, which waits for the user's answer. */
export interface WaitingDraft {
  readonly id: string;
  readonly draft: Draft;
  readonly answer: (isAccepted: boolean) => void;
}

/** The first one is shown. */
export const useDrafts = create<{ waiting: readonly WaitingDraft[] }>(() => ({ waiting: [] }));

/** Shows a draft to the user, and answers whether it is to be added. */
export const askAboutDraft = (draft: Draft): Promise<boolean> =>
  new Promise(resolve => {
    const id = crypto.randomUUID();
    const answer = (isAccepted: boolean): void => {
      useDrafts.setState(({ waiting }) => ({ waiting: waiting.filter(other => other.id !== id) }));
      resolve(isAccepted);
    };
    useDrafts.setState(({ waiting }) => ({ waiting: [...waiting, { id, draft, answer }] }));
  });
