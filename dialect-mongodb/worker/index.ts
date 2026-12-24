import { defineWorkerExtension } from '@host/worker/define';
import { isMongoReadOnly, mongoCore } from '@ext/dialect-mongodb/shared';
import { MongoAdapter } from './MongoAdapter';
import { mongoIndexOps } from './ops.indexes';
import { mongoSchemaOps } from './ops.schema';

export const { core, createAdapter, isReadOnly, ops } = defineWorkerExtension<MongoAdapter>({
  kind: 'dialect',
  core: mongoCore,
  createAdapter: () => new MongoAdapter(),
  isReadOnly: config => isMongoReadOnly(config),
  ops: { ...mongoSchemaOps, ...mongoIndexOps }
});
