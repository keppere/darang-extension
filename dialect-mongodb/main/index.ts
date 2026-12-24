import { defineMainExtension } from '@host/main/define';
import {
  commonExportStrategy,
  defaultRunFileDbOps,
  selectAllExportRows,
  type DialectMain
} from '@host/main/dialects';
import { mongoCore } from '@ext/dialect-mongodb/shared';
import {
  MONGO_READ_STATEMENT,
  mongoReadResults,
  mongoSampleQuery,
  refuseMongoRead
} from '@ext/dialect-mongodb/shared/mongoAssistant';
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
      'Write queries in mongosh syntax: db.<collection>.find({…}).sort({…}).limit(n), aggregate([…]), countDocuments, distinct, updateOne and so on.',
      'A statement holds data only: no JavaScript variables, functions, loops, spread or `use <database>`. Use db.getCollection("name") for a collection name that is not a plain word.',
      'Write typed values as ObjectId("…"), ISODate("…"), NumberLong("…") and NumberDecimal("…"): a string never matches an ObjectId or a date.',
      'Every find needs a limit, and an aggregation over a large collection starts with $match.'
    ],
    reads: {
      statement: MONGO_READ_STATEMENT,
      refuse: refuseMongoRead,
      results: mongoReadResults,
      sample: mongoSampleQuery
    }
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
