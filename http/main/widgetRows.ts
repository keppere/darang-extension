import { NOT_ALLOWED_TEXT } from '@ext/http/shared/scripts/scriptTexts';
import { clamp } from '@shared/utils/math';
import type { HttpRowsOutcome, HttpRowsRequest, RowsRefusal } from '../shared/blocks/rows.types';
import { MAX_FORMATTED_BYTES } from '../shared/bodyFormat';
import { overridesMethod } from '../shared/production';
import { MAX_TABLE_ROWS } from '../shared/replyTable';
import { totalTimeOf, type HttpReply } from '../shared/send.types';
import type { EngineClient } from './engineClient';
import type { RequestRunner, ShownRequest } from './requestRunner';

/** Stricter than what is read elsewhere: a widget sends by itself, again and again. */
const FEEDING_METHODS = new Set(['GET', 'HEAD']);

function refusalOf({ method, headers, goesToKnownOrigin }: ShownRequest): RowsRefusal | undefined {
  if (!FEEDING_METHODS.has(method.trim().toUpperCase()) || overridesMethod(headers)) {
    return 'changes-data';
  }
  return goesToKnownOrigin ? undefined : 'unknown-address';
}

export interface WidgetRows {
  read(request: HttpRowsRequest): Promise<HttpRowsOutcome>;
  cancel(sendId: string): void;
  cancelAll(): void;
}

export interface WidgetRowsDeps {
  runner: Pick<RequestRunner, 'sendUnattended'>;
  engine: Pick<EngineClient, 'call' | 'discard'>;
}

/** Sends requests for widgets. What is refused here is refused whatever the window asks for. */
export function createWidgetRows({ runner, engine }: WidgetRowsDeps): WidgetRows {
  const running = new Map<string, AbortController>();

  async function tableOfReply(
    { replyId, status, body }: HttpReply,
    { path, maxRows }: HttpRowsRequest
  ) {
    const isWhole = body.problem === undefined && status >= 200 && status < 300;
    if (!isWhole) return undefined;
    const table = await engine.call('read-table', { replyId, path });
    if (!table.ok) return table;
    const limit = clamp(Math.trunc(maxRows) || 0, 1, MAX_TABLE_ROWS);
    return { ...table, rows: table.rows.slice(0, limit) };
  }

  async function send(request: HttpRowsRequest, signal: AbortSignal): Promise<HttpRowsOutcome> {
    let refusal: RowsRefusal | undefined;
    const outcome = await runner.sendUnattended(
      {
        environmentId: request.environmentId,
        requestId: request.requestId,
        request: request.request,
        collectionVariables: request.collectionVariables,
        values: request.values,
        maxBodyBytes: MAX_FORMATTED_BYTES
      },
      {
        signal,
        isRecorded: false,
        async approve(shown) {
          refusal = refusalOf(shown);
          return refusal === undefined;
        }
      }
    );
    switch (outcome.kind) {
      case 'cancelled':
        if (signal.aborted) return { kind: 'cancelled' };
        // Nobody stopped it, so it stopped at a question.
        return { kind: 'refused', reason: refusal ?? 'has-question' };
      case 'failed':
        return { kind: 'failed', message: outcome.message };
      case 'scripts-not-allowed':
        return { kind: 'failed', message: NOT_ALLOWED_TEXT };
      case 'problems':
        return outcome;
      case 'reply': {
        const { reply } = outcome;
        try {
          return {
            kind: 'reply',
            status: reply.status,
            statusText: reply.statusText,
            duration: totalTimeOf(reply.hops),
            stoppedRedirect: reply.stoppedRedirect,
            bodyProblem: reply.body.problem,
            table: await tableOfReply(reply, request)
          };
        } finally {
          engine.discard([reply.replyId]);
        }
      }
      default:
        return outcome satisfies never;
    }
  }

  return {
    async read(request) {
      const abort = new AbortController();
      running.set(request.sendId, abort);
      try {
        return await send(request, abort.signal);
      } finally {
        running.delete(request.sendId);
      }
    },
    cancel: sendId => running.get(sendId)?.abort(),
    cancelAll() {
      for (const abort of running.values()) abort.abort();
    }
  };
}
