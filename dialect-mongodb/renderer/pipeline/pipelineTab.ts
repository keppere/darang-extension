import { lazy } from 'react';
import { readTabPayload } from '@host/renderer/tabs';
import type { MongoCollectionRef } from '../collectionTabs';

export interface MongoPipelineTabPayload extends MongoCollectionRef {
  /** The pipeline as it is written, saved with the tab. */
  readonly text?: string;
  /** The text a view was last made from. */
  readonly savedText?: string;
}

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    'mongo-pipeline': MongoPipelineTabPayload;
  }
}

export const MONGO_PIPELINE_TAB_KIND = 'mongo-pipeline' as const;

/** Whether closing the tab would lose a pipeline that someone wrote. */
export function hasUnsavedPipeline(tabId: string): boolean {
  const { text = '', savedText } = readTabPayload(tabId, MONGO_PIPELINE_TAB_KIND) ?? {};
  return text !== savedText && /[^\s[\];]/.test(text);
}

export const LazyMongoPipelineTab = lazy(() =>
  import('./MongoPipelineTab').then(module => ({ default: module.MongoPipelineTab }))
);
