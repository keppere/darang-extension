import { defineMainExtension } from '@host/main/define';
import {
  commonExportStrategy,
  defaultRunFileDbOps,
  selectAllExportRows,
  type DialectMain
} from '@host/main/dialects';
import { mongoCore } from '@ext/dialect-mongodb/shared';
import { registerMongoHandlers, stopMongoJobs } from './handlers';
import { mongoJobs } from './transfer';

// SQL dumps, backup and SQL files are off by capability, so the host never asks these strategies for MongoDB objects.
export const mongoMain: DialectMain = {
  exportDialect: commonExportStrategy,
  exportSelect: selectAllExportRows,
  runFileDbOps: defaultRunFileDbOps,
  jobs: mongoJobs,
  aiProfile: {
    label: 'MongoDB (documents, not SQL)',
    rules: [
      'This connection is a MongoDB server, not a SQL database. Never write SQL statements against it.',
      'Write queries in mongosh syntax, and say that Darang cannot run them on this connection yet.'
    ]
  }
};

export const mongoMainExtension = defineMainExtension({
  kind: 'dialect',
  core: mongoCore,
  main: mongoMain,
  activate: registerMongoHandlers,
  deactivate: stopMongoJobs
});

export const mongoMainPack = mongoMainExtension.pack;
