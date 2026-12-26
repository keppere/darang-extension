import type { RedirectStop } from '../redirects';
import type { HttpReplyTable } from '../replyTable';
import type { HttpBodyProblem, HttpSendRequest, RequestProblem } from '../send.types';

/** For a widget: nobody is there to answer a question, and nothing of it is kept but the rows. */
export type HttpRowsRequest = Pick<
  HttpSendRequest,
  'request' | 'requestId' | 'collectionVariables' | 'values'
> & {
  /** Made by the window, so that it can cancel. */
  sendId: string;
  environmentId: string;
  /** The list to read, or else the first. */
  path?: string;
  maxRows: number;
};

/**
 * Why a request does not feed a widget: it can change something, it goes to an address the environment does not name, or
 * there was a question on its way.
 */
export type RowsRefusal = 'changes-data' | 'unknown-address' | 'has-question';

export type HttpRowsOutcome =
  | { kind: 'refused'; reason: RowsRefusal }
  | { kind: 'problems'; problems: RequestProblem[] }
  | { kind: 'failed'; message: string }
  | { kind: 'cancelled' }
  | {
      kind: 'reply';
      status: number;
      statusText: string;
      /** Milliseconds, redirects included. */
      duration: number;
      stoppedRedirect?: RedirectStop;
      bodyProblem?: HttpBodyProblem;
      /** Only of a whole reply that is a success. */
      table?: HttpReplyTable;
    };
