import { useEffect, useEffectEvent, useState } from 'react';
import { sleep } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import { readEjsonObject } from '@ext/dialect-mongodb/shared/mongoEjson';
import { offeredFields, type OfferedField } from '@ext/dialect-mongodb/shared/transfer/csvFields';
import type { MongoExportQuery, MongoExportSource } from '@ext/dialect-mongodb/shared/transfer/ops';
import { callMongo } from '../mongo.api';
import type { ExportSubject } from './transferDialog.store';

/** A pipeline is typed letter by letter; it is asked about once the typing stops. */
const TYPING_PAUSE_MS = 600;

export type FieldsRead =
  | { readonly kind: 'reading' }
  | { readonly kind: 'read'; readonly documents: number }
  | { readonly kind: 'failed'; readonly message: string };

interface FieldsAnswer {
  readonly read: FieldsRead;
  readonly offered?: readonly OfferedField[];
}

async function readFields(
  connectionId: string,
  query: MongoExportQuery,
  signal: AbortSignal
): Promise<FieldsAnswer> {
  try {
    if (query.source.kind === 'aggregate') await sleep(TYPING_PAUSE_MS, signal);
    const sample = await callMongo(connectionId, 'mongo.exportSample', query, { signal });
    const documents = sample.documentEjsons.map(readEjsonObject);
    return {
      read: { kind: 'read', documents: documents.length },
      offered: offeredFields(documents)
    };
  } catch (err) {
    return { read: { kind: 'failed', message: errorMessage(err) } };
  }
}

/** Reads the fields of the first documents an export would write. `source` is undefined while they are not needed. */
export function useOfferedFields(
  { connectionId, database, collection }: ExportSubject,
  source: MongoExportSource | undefined,
  onRead: (offered: readonly OfferedField[]) => void
): FieldsRead {
  const [answer, setAnswer] = useState<{ request: string; read: FieldsRead }>();
  // The same query is not asked again only because it was made anew.
  const request = source && JSON.stringify({ database, collection, source });

  const take = useEffectEvent((asked: string, { read, offered }: FieldsAnswer) => {
    setAnswer({ request: asked, read });
    if (offered) onRead(offered);
  });

  useEffect(() => {
    if (request === undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    const query = JSON.parse(request) as MongoExportQuery;
    void readFields(connectionId, query, signal).then(fields => {
      if (!signal.aborted) take(request, fields);
    });
    return () => controller.abort();
  }, [connectionId, request]);

  return answer && answer.request === request ? answer.read : { kind: 'reading' };
}
