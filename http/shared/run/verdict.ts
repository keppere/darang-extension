import { NOT_ALLOWED_TEXT } from '@ext/http/shared/scripts/scriptTexts';
import type { HttpRequestTemplate } from '../collection.types';
import { fillProblemText } from '../fillProblemText';
import { historyTemplate, historyUrl } from '../historyTemplate';
import { totalTimeOf, type HttpHop, type HttpSendOutcome } from '../send.types';
import type { HttpRunEntry, HttpRunFailure } from './run.types';

const MAX_MESSAGE = 1000;
const MAX_URL = 2000;

const cut = (text: string, limit: number): string =>
  text.length > limit ? `${text.slice(0, limit)}…` : text;

/** The address that was asked for. Where redirects led is the server's text, and in the reply. */
function sentUrl(hops: readonly HttpHop[], request: HttpRequestTemplate): string | undefined {
  if (hops.length === 0) return undefined;
  return cut(historyUrl(hops[0].url, request, historyTemplate(request).hidden), MAX_URL);
}

export interface VerdictOptions {
  request: HttpRequestTemplate;
  failsOnErrorStatus: boolean;
}

/**
 * Whether a request of a run did what it should. It failed when no whole reply came, or when a check of it failed. One
 * without checks fails on its status only when the user asked for that.
 */
export function verdictOf(
  outcome: Exclude<HttpSendOutcome, { kind: 'ask' }>,
  { request, failsOnErrorStatus }: VerdictOptions
): Omit<HttpRunEntry, 'iteration' | 'request'> {
  const noReply = (message: string, hops: readonly HttpHop[] = []): HttpRunFailure => ({
    kind: 'no-reply',
    message: cut(message, MAX_MESSAGE),
    url: sentUrl(hops, request)
  });
  switch (outcome.kind) {
    case 'problems':
      return {
        failure: noReply(
          `Nothing was sent. ${[...new Set(outcome.problems.map(fillProblemText))].join(' ')}`
        )
      };
    case 'failed':
      return {
        timeMs: outcome.hops.length > 0 ? totalTimeOf(outcome.hops) : undefined,
        failure: noReply(outcome.message, outcome.hops)
      };
    case 'scripts-not-allowed':
      return { failure: noReply(`Nothing was sent. ${NOT_ALLOWED_TEXT}`) };
    case 'cancelled':
      return { failure: noReply('The request was stopped.') };
    case 'reply':
      break;
    default:
      return outcome satisfies never;
  }

  const { status, hops, body, checks, captured = [], scripts = [] } = outcome.reply;
  const failedChecks = (checks ?? []).filter(({ isPassed }) => !isPassed);
  const notes = [
    ...captured.flatMap(({ variable, problem }) =>
      problem === undefined ? [] : [`${variable || 'A value'} was not saved: ${problem}`]
    ),
    ...scripts.flatMap(({ notes }) => notes)
  ].map(note => cut(note, MAX_MESSAGE));
  const failure = (): HttpRunFailure | undefined => {
    const failed = failedChecks.length > 0 ? failedChecks : undefined;
    if (body.problem?.kind === 'incomplete') {
      return { ...noReply(body.problem.message, hops), checks: failed };
    }
    if (failed) return { kind: 'checks', checks: failed, url: sentUrl(hops, request) };
    if (!checks && failsOnErrorStatus && status >= 400) {
      const message = `The status is ${status}, and the request has no checks.`;
      return { kind: 'status', message, url: sentUrl(hops, request) };
    }
    return undefined;
  };
  return {
    status,
    timeMs: totalTimeOf(hops),
    checksPassed: checks && checks.length - failedChecks.length,
    checksFailed: checks && failedChecks.length,
    failure: failure(),
    notes: notes.length > 0 ? notes : undefined
  };
}
