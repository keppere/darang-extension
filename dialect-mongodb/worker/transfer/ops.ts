// The dialect ops of import and export, which their jobs call.

import type { DialectWorkerOps } from '@host/worker/dialect';
import '@ext/dialect-mongodb/shared/transfer/ops';
import type { MongoAdapter } from '../MongoAdapter';
import { closeExport, exportSample, nextExportBatch, openExport } from './exportCursors';
import { checkImport, importBatch } from './importBatches';

export const mongoTransferOps = {
  'mongo.exportSample': {
    writes: false,
    run: (adapter, req, { signal }) => exportSample(adapter, req, signal)
  },
  'mongo.exportOpen': {
    writes: false,
    run: async (adapter, req) => openExport(adapter, req)
  },
  'mongo.exportNext': {
    writes: false,
    run: (adapter, req, { signal }) => nextExportBatch(adapter, req, signal)
  },
  'mongo.exportClose': {
    writes: false,
    run: (adapter, req) => closeExport(adapter, req)
  },
  // The check reads, but only an import asks it, so that a read-only connection refuses before the file is opened.
  'mongo.importCheck': {
    writes: true,
    run: (adapter, req, { signal }) => checkImport(adapter, req, signal)
  },
  'mongo.importBatch': {
    writes: true,
    run: (adapter, req, { signal }) => importBatch(adapter, req, signal)
  }
} satisfies DialectWorkerOps<MongoAdapter>;
