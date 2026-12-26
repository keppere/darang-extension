import { create } from 'zustand';
import type { ScriptPhase } from '@ext/http/shared/scripts/script.types';

/** A script as it is shown to the user, once for all the requests that have it. */
export interface ReviewedScript {
  phase: ScriptPhase;
  text: string;
  requestNames: readonly string[];
}

export type ReviewPurpose = 'send' | 'run';

/** A question about scripts that waits for its answer. */
export interface ScriptReview {
  readonly id: string;
  readonly purpose: ReviewPurpose;
  readonly scripts: readonly ReviewedScript[];
  readonly answer: (isAllowed: boolean) => void;
}

/** The first one is shown. */
export const useScriptReviews = create<{ waiting: readonly ScriptReview[] }>(() => ({
  waiting: []
}));

/** Shows scripts to the user, and answers whether they may run here. */
export const askAboutScripts = (
  purpose: ReviewPurpose,
  scripts: readonly ReviewedScript[]
): Promise<boolean> =>
  new Promise(resolve => {
    const id = crypto.randomUUID();
    const answer = (isAllowed: boolean): void => {
      useScriptReviews.setState(({ waiting }) => ({
        waiting: waiting.filter(review => review.id !== id)
      }));
      resolve(isAllowed);
    };
    useScriptReviews.setState(({ waiting }) => ({
      waiting: [...waiting, { id, purpose, scripts, answer }]
    }));
  });
