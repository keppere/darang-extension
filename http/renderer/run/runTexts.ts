import type { HttpRunEntry, HttpRunState } from '@ext/http/shared/run/run.types';
import { formatDuration } from '../response/replyTexts';
import type { RunReport } from './runs.store';

const STATES: Record<HttpRunState, string> = {
  running: 'Running',
  finished: 'Finished',
  stopped: 'Stopped at the first failure',
  cancelled: 'Cancelled'
};

/** How a run is doing: "Running, 3 of 10", or how it ended and how long it took. */
export function runStateText({
  state,
  totals,
  info,
  endedAt,
  ask,
  deletedEnvironment
}: Pick<
  RunReport,
  'state' | 'totals' | 'info' | 'endedAt' | 'ask' | 'deletedEnvironment'
>): string {
  const done = (totals.passed + totals.failed).toLocaleString('en');
  const progress = `${done} of ${totals.planned.toLocaleString('en')}`;
  if (state === 'running')
    return `${ask ? 'Waiting for your answer' : STATES.running}, ${progress}`;
  const time = endedAt === undefined ? '' : ` in ${formatDuration(endedAt - info.startedAt)}`;
  const reason =
    deletedEnvironment === undefined
      ? ''
      : ` because the environment “${deletedEnvironment}” was deleted`;
  return `${STATES[state]}${reason}${state === 'finished' ? '' : `, ${progress}`}${time}`;
}

/** Why a request failed, in one line. */
export function failureText({ failure, checksFailed = 0 }: HttpRunEntry): string {
  if (!failure) return '';
  if (failure.message !== undefined) return failure.message;
  if (failure.kind === 'no-reply') return 'No reply came.';
  if (failure.kind === 'status') return 'The status is an error.';
  const [first] = failure.checks ?? [];
  const others = checksFailed - 1;
  if (!first) return `${checksFailed} ${checksFailed === 1 ? 'check' : 'checks'} failed.`;
  const { subject, demand = '', actual, problem } = first;
  const found =
    problem ?? (actual === undefined ? '' : `It was ${actual === '' ? 'empty' : actual}.`);
  const more = others > 0 ? `${others} more ${others === 1 ? 'check' : 'checks'} failed.` : '';
  return [`Expected: ${`${subject} ${demand}`.trim()}.`, found, more].filter(Boolean).join(' ');
}
