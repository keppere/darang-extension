// The pack's dialect ops in the DB worker. One that changes data declares `writes: true`, so that the worker refuses it on
// a read-only connection.

import type { DialectWorkerOps, DialectWorkerStreams } from '@host/worker/dialect';

import type { MongoAdapter } from './MongoAdapter';
import { openChanges } from './mongoChanges';
import { applyEdits, deleteDocuments } from './mongoEdits';
import { insertDocuments } from './mongoInserts';
import { collectionInfo, countDocuments, findPage, readDocument } from './mongoReads';
import { mongoTransferOps } from './transfer/ops';

export const mongoWorkerOps = {
  'mongo.findPage': {
    writes: false,
    run: (adapter, req, { signal }) => findPage(adapter, req, signal)
  },
  'mongo.readDocument': {
    writes: false,
    run: (adapter, req, { signal }) => readDocument(adapter, req, signal)
  },
  'mongo.count': {
    writes: false,
    run: (adapter, req, { signal }) => countDocuments(adapter, req, signal)
  },
  'mongo.collectionInfo': {
    writes: false,
    run: (adapter, req, { signal }) => collectionInfo(adapter, req, signal)
  },
  'mongo.applyEdits': {
    writes: true,
    run: (adapter, req, { signal }) => applyEdits(adapter, req, signal)
  },
  'mongo.insertDocuments': {
    writes: true,
    run: (adapter, req, { signal }) => insertDocuments(adapter, req, signal)
  },
  'mongo.deleteDocuments': {
    writes: true,
    run: (adapter, req, { signal }) => deleteDocuments(adapter, req, signal)
  },
  ...mongoTransferOps
} satisfies DialectWorkerOps<MongoAdapter>;

export const mongoWorkerStreams: DialectWorkerStreams<MongoAdapter> = {
  'mongo.changes': { open: openChanges }
};
