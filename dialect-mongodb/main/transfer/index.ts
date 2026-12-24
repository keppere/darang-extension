// The pack's jobs, which the host runs in its job worker (`DialectMain.jobs`).

import type { DialectJobTable } from '@host/shared/dialects';
import { runExportJob } from './exportJob';
import { runImportJob } from './importJob';
import { runPreviewJob } from './previewJob';

export const mongoJobs = {
  'mongo.export': { run: runExportJob },
  'mongo.import': { run: runImportJob },
  'mongo.importPreview': { run: runPreviewJob }
} satisfies DialectJobTable;
