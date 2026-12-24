import { defineWorkerExtension } from '@host/worker/define';
import { isMongoReadOnly, mongoCore } from '@ext/dialect-mongodb/shared';
import { MongoAdapter } from './MongoAdapter';

export const { core, createAdapter, isReadOnly } = defineWorkerExtension({
  kind: 'dialect',
  core: mongoCore,
  createAdapter: () => new MongoAdapter(),
  isReadOnly: config => isMongoReadOnly(config)
});
