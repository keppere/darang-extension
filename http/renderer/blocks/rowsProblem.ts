import { formatBytesKB } from '@host/renderer/platform';
import type { HttpRowsOutcome, RowsRefusal } from '@ext/http/shared/blocks/rows.types';
import { MAX_FORMATTED_BYTES } from '@ext/http/shared/bodyFormat';
import { fillProblemText } from '@ext/http/shared/fillProblemText';
import { redirectStopText } from '@ext/http/shared/redirectStopText';
import type { HttpReplyTable } from '@ext/http/shared/replyTable';
import type { HttpBodyProblem } from '@ext/http/shared/send.types';
import { PROBLEM_PLACES } from '../response/replyTexts';

const REFUSALS: Record<RowsRefusal, string> = {
  'changes-data':
    'Only a request that reads (GET or HEAD) can feed a widget. This one can change something, so it was not sent.',
  'unknown-address':
    'This request goes to an address its environment does not name, so it was not sent. Send it from its own tab once and always allow the address, or add the address to the environment.',
  'has-question':
    'This request needs an answer from you before it can be sent, which a widget cannot ask for. Send it from its own tab, or sign in there, and then refresh the widget.'
};

const TABLES: Record<Extract<HttpReplyTable, { ok: false }>['reason'], string> = {
  'too-large': `The reply is longer than ${formatBytesKB(MAX_FORMATTED_BYTES)}, which is too much for a widget.`,
  'not-json': 'The reply is not complete JSON, so it has no rows.',
  'no-list': 'There is no list in the reply, so it has no rows.'
};

function bodyText(problem: HttpBodyProblem): string {
  switch (problem.kind) {
    case 'too-large':
      return TABLES['too-large'];
    case 'incomplete':
      return `The reply did not come whole. ${problem.message}`;
    case 'unknown-encoding':
      return `The reply is compressed in a way Darang cannot read (${problem.encoding}).`;
    default:
      return problem satisfies never;
  }
}

/** Why there are no rows to chart, or nothing when `outcome` has them. */
export function rowsProblem(outcome: HttpRowsOutcome, path?: string): string | undefined {
  switch (outcome.kind) {
    case 'refused':
      return REFUSALS[outcome.reason];
    case 'problems':
      return `Nothing was sent. ${outcome.problems
        .map(problem => `${PROBLEM_PLACES[problem.place]}: ${fillProblemText(problem)}`)
        .join(' ')}`;
    case 'failed':
      return `No reply came. ${outcome.message}`;
    case 'cancelled':
      return 'The request was stopped.';
    case 'reply': {
      const { status, statusText, stoppedRedirect, bodyProblem, table } = outcome;
      if (stoppedRedirect) return redirectStopText(stoppedRedirect);
      if (status < 200 || status >= 300) {
        return `The server answered ${`${status} ${statusText}`.trim()}.`;
      }
      if (bodyProblem) return bodyText(bodyProblem);
      if (!table) return TABLES['not-json'];
      if (!table.ok) return TABLES[table.reason];
      // The table falls back to another list, whose rows are not what the widget charts.
      if (path !== undefined && table.path !== path)
        return `There is no list at ${path} in the reply.`;
      return undefined;
    }
    default:
      return outcome satisfies never;
  }
}
