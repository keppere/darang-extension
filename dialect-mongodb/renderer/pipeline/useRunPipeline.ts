import { useEffect, useRef, useState } from 'react';
import { hostDialogs } from '@host/renderer/dialogs';
import { log as rootLog } from '@host/renderer/log';
import { getHostConnection } from '@host/renderer/query';
import { guardMongoCommand } from '@ext/dialect-mongodb/shared';
import { writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { mongoObject, type MongoArray } from '@ext/dialect-mongodb/shared/mongoValue';
import { leftBehind, writtenBy } from '@ext/dialect-mongodb/shared/pipelineOps';
import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import type { MongoCollectionRef } from '../collectionTabs';
import { callMongo } from '../mongo.api';
import { refreshDatabase } from '../refreshDatabase';

const log = rootLog.child('mongo-pipeline');

/** What the user must know before it runs, or undefined for a pipeline that only reads. */
export function writeWarning(
  { database, collection }: MongoCollectionRef,
  pipeline: MongoArray
): readonly string[] | undefined {
  const { access, confirm } = guardMongoCommand({
    kind: 'aggregate',
    collection,
    pipeline,
    options: mongoObject()
  });
  if (access !== 'write') return undefined;
  const written = writtenBy(pipeline, database);
  if (written === undefined) return confirm;
  // The guard says the same of every collection; this names it.
  const [operator] = written.split(' ');
  return [written, ...confirm.filter(reason => !reason.startsWith(operator))];
}

export interface RunPipeline {
  readonly isRunning: boolean;
  readonly outcome?: { readonly tone: 'info' | 'error'; readonly text: string };
  /** Asks first, always. */
  readonly run: (pipeline: MongoArray, warning: readonly string[]) => Promise<void>;
  readonly stop: () => void;
}

/** Runs a pipeline that ends in `$out` or `$merge`. Closing the tab stops it on the server. */
export function useRunPipeline({
  connectionId,
  database,
  collection
}: MongoCollectionRef): RunPipeline {
  const [isRunning, setIsRunning] = useState(false);
  const [outcome, setOutcome] = useState<RunPipeline['outcome']>();
  const running = useRef<AbortController>(undefined);
  useEffect(() => () => running.current?.abort(), []);

  const run = async (pipeline: MongoArray, warning: readonly string[]) => {
    const connection = getHostConnection(connectionId);
    const production =
      connection?.environment === 'production' ? ` "${connection.name}" is tagged PRODUCTION.` : '';
    const isConfirmed = await hostDialogs.confirm({
      title: 'Run Pipeline',
      message: `Run the whole pipeline on "${database}.${collection}"? ${warning.join(' ')}${production}`,
      confirmText: 'Run and Write',
      isDangerous: true
    });
    if (!isConfirmed) return;
    const controller = new AbortController();
    running.current = controller;
    setIsRunning(true);
    setOutcome(undefined);
    try {
      const request = { database, collection, pipelineEjson: writeEjson(pipeline), isConfirmed };
      const { signal } = controller;
      const result = await callMongo(connectionId, 'mongo.runPipeline', request, { signal });
      setOutcome(
        result.kind === 'done'
          ? { tone: 'info', text: 'The pipeline has run and written its result.' }
          : { tone: result.kind === 'stopped' ? 'info' : 'error', text: result.message }
      );
    } catch (err) {
      // A Stop can also cut the way to the answer.
      setOutcome(
        controller.signal.aborted
          ? { tone: 'info', text: `Stopped. ${leftBehind(pipeline, true)}` }
          : { tone: 'error', text: errorMessage(err) }
      );
    } finally {
      setIsRunning(false);
      // Also after a failure or a stop: the target may be there by then.
      const refresh = refreshDatabase(connectionId, database);
      void bestEffort(refresh, 'showing what the pipeline wrote', log);
    }
  };
  return { isRunning, outcome, run, stop: () => running.current?.abort() };
}
