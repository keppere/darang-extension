import { useEffect, useState } from 'react';
import { useHostConnectionStatuses } from '@host/renderer/query';
import type { MongoPipelinePreview } from '@ext/dialect-mongodb/shared/pipelineOps';
import { errorMessage } from '@shared/utils/errors';
import type { MongoCollectionRef } from '../collectionTabs';
import { callMongo } from '../mongo.api';

/** While someone types, only the text they stop at is run. */
const PREVIEW_DELAY_MS = 400;

type Ending =
  | { readonly kind: 'done'; readonly preview: MongoPipelinePreview }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'stopped' };

export interface StagePreview {
  readonly isConnected: boolean;
  readonly isLoading: boolean;
  /** Of the pipeline as it is now; absent while it runs. */
  readonly ending?: Ending;
  /** The last documents that were read, also from the pipeline before its last change. */
  readonly preview?: MongoPipelinePreview;
  readonly stop: () => void;
  readonly runAgain: () => void;
}

/** Runs the preview each time the pipeline changes. The run before it, and one nobody waits for any more, is stopped on the server. */
export function useStagePreview(
  { connectionId, database, collection }: MongoCollectionRef,
  pipelineEjson: string | undefined
): StagePreview {
  const isConnected = useHostConnectionStatuses()[connectionId] === 'connected';
  const [last, setLast] = useState<{ pipelineEjson: string; ending: Ending }>();
  const [preview, setPreview] = useState<MongoPipelinePreview>();
  const ending = last && last.pipelineEjson === pipelineEjson ? last.ending : undefined;
  const isLoading = pipelineEjson !== undefined && isConnected && !ending;

  useEffect(() => {
    if (!isLoading || pipelineEjson === undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    const end = (result: Ending) => {
      if (!signal.aborted) setLast({ pipelineEjson, ending: result });
    };
    const run = async () => {
      try {
        const request = { database, collection, pipelineEjson };
        const result = await callMongo(connectionId, 'mongo.previewPipeline', request, { signal });
        if (!signal.aborted) setPreview(result);
        end({ kind: 'done', preview: result });
      } catch (err) {
        end({ kind: 'failed', message: errorMessage(err) });
      }
    };
    const timer = setTimeout(() => void run(), PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [isLoading, connectionId, database, collection, pipelineEjson]);

  return {
    isConnected,
    isLoading,
    ending,
    preview,
    stop: () => {
      if (pipelineEjson !== undefined) setLast({ pipelineEjson, ending: { kind: 'stopped' } });
    },
    runAgain: () => setLast(undefined)
  };
}
