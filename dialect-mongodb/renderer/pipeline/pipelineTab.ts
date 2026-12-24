import { lazy } from 'react';
import type { MongoCollectionRef } from '../collectionTabs';

export interface MongoPipelineTabPayload extends MongoCollectionRef {
  /** The pipeline as it is written, saved with the tab. */
  readonly text?: string;
}

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    'mongo-pipeline': MongoPipelineTabPayload;
  }
}

export const MONGO_PIPELINE_TAB_KIND = 'mongo-pipeline' as const;

export const LazyMongoPipelineTab = lazy(() =>
  import('./MongoPipelineTab').then(module => ({ default: module.MongoPipelineTab }))
);
