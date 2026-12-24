import { defineWorkerExtension } from '@host/worker/define';
import { isMongoReadOnly, mongoCore } from '@ext/dialect-mongodb/shared';
import type { MongoOpId } from '@ext/dialect-mongodb/shared/ops';
import { MongoAdapter } from './MongoAdapter';
import { mongoWorkerOps, mongoWorkerStreams } from './ops';
import { mongoExplainOps } from './ops.explain';
import { mongoIndexOps } from './ops.indexes';
import { mongoInsightsOps } from './ops.insights';
import { mongoPipelineOps } from './ops.pipeline';
import { mongoSchemaOps } from './ops.schema';
import { mongoSearchOps } from './ops.search';
import { mongoValidationOps } from './ops.validation';
import { mongoTopologyOps } from './ops.topology';

export const { core, createAdapter, ops, streams, isReadOnly } =
  defineWorkerExtension<MongoAdapter>({
    kind: 'dialect',
    core: mongoCore,
    createAdapter: () => new MongoAdapter(),
    ops: {
      ...mongoWorkerOps,
      ...mongoSchemaOps,
      ...mongoIndexOps,
      ...mongoSearchOps,
      ...mongoPipelineOps,
      ...mongoValidationOps,
      ...mongoTopologyOps,
      ...mongoExplainOps,
      ...mongoInsightsOps
    } satisfies Record<MongoOpId, unknown>,
    streams: mongoWorkerStreams,
    isReadOnly: config => isMongoReadOnly(config)
  });
