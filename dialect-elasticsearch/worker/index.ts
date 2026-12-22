import { defineWorkerExtension } from '@host/worker/define';
import { elasticsearchCore } from '@ext/dialect-elasticsearch/shared';
import { ElasticsearchAdapter } from './ElasticsearchAdapter';

/** The DB worker registers `core` before it creates an adapter (its SQL rules run here too). */
export const { core, createAdapter } = defineWorkerExtension({
  kind: 'dialect',
  core: elasticsearchCore,
  createAdapter: () => new ElasticsearchAdapter()
});
