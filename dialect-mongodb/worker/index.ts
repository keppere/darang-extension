import { defineWorkerExtension } from '@host/worker/define';
import { isMongoReadOnly, mongoCore } from '@ext/dialect-mongodb/shared';
import { MongoAdapter } from './MongoAdapter';
import { mongoWorkerOps } from './ops';

export const { core, createAdapter, ops, isReadOnly } = defineWorkerExtension({
  kind: 'dialect',
  core: mongoCore,
  createAdapter: () => new MongoAdapter(),
  ops: mongoWorkerOps,
  isReadOnly: config => isMongoReadOnly(config)
});
