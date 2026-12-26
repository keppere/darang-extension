import { randomUUID } from 'node:crypto';
import { broadcast } from '@host/main/ipcEvents';
import { getLocalDb } from '@host/main/localDatabase';
import { requireUserId } from '@host/main/sealedConnections';
import { bestEffort } from '@shared/utils/async';
import type { Logger } from '@shared/utils/logger';
import type { HttpRequestTemplate } from '../shared/collection.types';
import { historyTemplate, historyUrl, historyValues } from '../shared/historyTemplate';
import type { HttpHistoryEntry, HttpHistoryFilter, HttpHistoryRow } from '../shared/history.types';
import { SOCKET_LABEL, socketUrl } from '../shared/socketRequest';
import { totalTimeOf, type HttpSendRequest } from '../shared/send.types';
import type { FinalOutcome } from './exchange';

const MAX_ROWS = 1000;

export interface RequestHistory {
  /** Notes who sends a request and when. What it resolves to takes the end, and never fails. */
  start(sending: Omit<HttpSendRequest, 'sendId'>): (outcome: FinalOutcome) => Promise<void>;
}

interface StoredRow {
  id: string;
  sentAt: number;
  environmentId: string | null;
  collectionId: string | null;
  requestId: string | null;
  name: string;
  method: string;
  url: string;
  status: number | null;
  durationMs: number;
  size: number | null;
}

const ROW_COLUMNS =
  'id, sentAt, environmentId, collectionId, requestId, name, method, url, status, durationMs, size';

const rowOf = (row: StoredRow): HttpHistoryRow => ({
  id: row.id,
  sentAt: row.sentAt,
  environmentId: row.environmentId ?? undefined,
  collectionId: row.collectionId ?? undefined,
  requestId: row.requestId ?? undefined,
  name: row.name,
  method: row.method,
  url: row.url,
  status: row.status ?? undefined,
  durationMs: row.durationMs,
  size: row.size ?? undefined
});

/** Writes one send. Its environment may have been deleted meanwhile, and its rows with it: then it is not kept. */
function insert(
  userId: string,
  sentAt: number,
  sending: Omit<HttpSendRequest, 'sendId'>,
  outcome: Extract<FinalOutcome, { kind: 'reply' | 'failed' }>
): void {
  const { environmentId, collectionId, requestId, name = '', request, values } = sending;
  const hops = outcome.kind === 'reply' ? outcome.reply.hops : outcome.hops;
  const last = hops.at(-1);
  // Nothing was sent.
  if (!last) return;
  const { template, isBodyLeftOut, hidden } = historyTemplate(request);
  const db = getLocalDb();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO http_history
         (id, userId, sentAt, environmentId, collectionId, requestId, name, template, isBodyLeftOut, method, url, status,
          durationMs, size)
       SELECT @id, @userId, @sentAt, @environmentId, @collectionId, @requestId, @name, @template, @isBodyLeftOut, @method,
         @url, @status, @durationMs, @size
       WHERE @environmentId IS NULL
         OR EXISTS (SELECT 1 FROM connections WHERE id = @environmentId AND userId = @userId AND isDeleted = 0)`
    ).run({
      id: randomUUID(),
      userId,
      sentAt,
      environmentId: environmentId ?? null,
      collectionId: collectionId ?? null,
      requestId: requestId ?? null,
      name,
      template: JSON.stringify({ ...template, values: values && historyValues(values) }),
      isBodyLeftOut: isBodyLeftOut ? 1 : 0,
      method: request.socket ? SOCKET_LABEL : hops[0].method,
      url: historyUrl(request.socket ? socketUrl(last.url) : last.url, request, hidden),
      status: outcome.kind === 'reply' ? outcome.reply.status : null,
      durationMs: Math.round(totalTimeOf(hops)),
      size: outcome.kind === 'reply' ? outcome.reply.body.size : null
    });
    db.prepare(
      `DELETE FROM http_history WHERE userId = @userId AND id NOT IN
         (SELECT id FROM http_history WHERE userId = @userId ORDER BY sentAt DESC, rowid DESC LIMIT ${MAX_ROWS})`
    ).run({ userId });
  })();
  broadcast('http:history-changed');
}

export function createRequestHistory(log: Pick<Logger, 'debug'>): RequestHistory {
  return {
    start(sending) {
      const sentAt = Date.now();
      // Whoever is signed in when it ends may be someone else.
      const owner = requireUserId();
      // Not every send gets as far as a row, and then nobody else hears of it.
      void bestEffort(owner, 'read whose history a request goes to', log);
      return async outcome => {
        if (outcome.kind !== 'reply' && outcome.kind !== 'failed') return;
        await bestEffort(
          async () => insert(await owner, sentAt, sending, outcome),
          'keep a request in the history',
          log
        );
      };
    }
  };
}

const escapeLike = (text: string): string => text.replace(/[\\%_]/g, '\\$&');

/** The earlier requests, the last one first. */
export async function listHistory({
  collectionId,
  search = ''
}: HttpHistoryFilter): Promise<HttpHistoryRow[]> {
  const userId = await requireUserId();
  const words = search.trim().split(/\s+/).filter(Boolean).slice(0, 10);
  const conditions = words.map(
    () => `AND (name || ' ' || method || ' ' || url) LIKE ? ESCAPE '\\'`
  );
  const rows = getLocalDb()
    .prepare(
      `SELECT ${ROW_COLUMNS} FROM http_history
       WHERE userId = ? AND (? IS NULL OR collectionId = ?) ${conditions.join(' ')}
       ORDER BY sentAt DESC, rowid DESC`
    )
    .all(
      userId,
      collectionId ?? null,
      collectionId ?? null,
      ...words.map(word => `%${escapeLike(word)}%`)
    ) as StoredRow[];
  return rows.map(rowOf);
}

/** One earlier request whole, or `undefined` when it is gone. */
export async function readHistory(id: string): Promise<HttpHistoryEntry | undefined> {
  const userId = await requireUserId();
  const row = getLocalDb()
    .prepare(
      `SELECT ${ROW_COLUMNS}, template, isBodyLeftOut FROM http_history WHERE userId = ? AND id = ?`
    )
    .get(userId, id) as (StoredRow & { template: string; isBodyLeftOut: number }) | undefined;
  if (!row) return undefined;
  // The values are kept with the template: the table was made before a request could have any.
  const { values, ...template } = JSON.parse(row.template) as HttpRequestTemplate &
    Pick<HttpHistoryEntry, 'values'>;
  return { ...rowOf(row), template, values, isBodyLeftOut: row.isBodyLeftOut === 1 };
}

/** Forgets the requests of one collection, or all of them. */
export async function clearHistory({
  collectionId
}: Pick<HttpHistoryFilter, 'collectionId'>): Promise<void> {
  const userId = await requireUserId();
  getLocalDb()
    .prepare('DELETE FROM http_history WHERE userId = ? AND (? IS NULL OR collectionId = ?)')
    .run(userId, collectionId ?? null, collectionId ?? null);
  broadcast('http:history-changed');
}
