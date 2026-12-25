import type { HttpRunData } from '@ext/http/shared/run/run.types';
import { pauseProblem, runSizeProblem } from '@ext/http/shared/run/runLimits';
import type { RunChoice } from './prepareRun';

/** What is chosen for the next run. Numbers are kept as they were typed. */
export interface RunSetupState {
  excludedIds: ReadonlySet<string>;
  iterations: string;
  pause: string;
  stopsAtFailure: boolean;
  failsOnErrorStatus: boolean;
  data?: HttpRunData;
}

export const INITIAL_SETUP: RunSetupState = {
  excludedIds: new Set(),
  iterations: '1',
  pause: '0',
  stopsAtFailure: false,
  failsOnErrorStatus: false
};

export type RunSetupAction =
  | { type: 'include'; ids: readonly string[]; isIncluded: boolean }
  | { type: 'change'; patch: Partial<Omit<RunSetupState, 'excludedIds'>> };

export function runSetupReducer(state: RunSetupState, action: RunSetupAction): RunSetupState {
  switch (action.type) {
    case 'include': {
      const excludedIds = new Set(state.excludedIds);
      for (const id of action.ids) {
        if (action.isIncluded) excludedIds.delete(id);
        else excludedIds.add(id);
      }
      return { ...state, excludedIds };
    }
    case 'change':
      return { ...state, ...action.patch };
    default:
      return action satisfies never;
  }
}

/** A whole number, or `NaN`: `1e3` and an empty field are none. */
const wholeNumber = (text: string): number => (/^\s*\d{1,9}\s*$/.test(text) ? Number(text) : NaN);

/** The choice for this many requests, and why it cannot run. */
export function choiceOf(
  { excludedIds, iterations, pause, stopsAtFailure, failsOnErrorStatus, data }: RunSetupState,
  requestCount: number
): { choice: RunChoice; iterations: number; problem?: string } {
  const count = data?.rowCount ?? wholeNumber(iterations);
  const pauseMs = wholeNumber(pause);
  return {
    choice: {
      excludedIds,
      data,
      options: {
        // Main takes the rows, but still reads this.
        iterations: count,
        pauseMs,
        stopsAtFailure,
        failsOnErrorStatus
      }
    },
    iterations: count,
    problem: runSizeProblem(requestCount, count) ?? pauseProblem(pauseMs)
  };
}
