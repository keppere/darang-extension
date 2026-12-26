import type { ExtensionManifest } from '@host/shared/extension';
import { COLLECTION_TYPE } from './shared/collectionDocument';
import { HTTP_LOCAL_TABLES } from './shared/localTables';
import { HTTP_CONNECTION_KIND } from './shared/environmentSummary';

export const manifest: ExtensionManifest = {
  id: 'http',
  label: 'HTTP client',
  description:
    'Send HTTP requests: collections saved with your workspace, and environments with secrets.',
  version: '1.0.0',
  // Keeps startup: saved environments are listed on Home and in the sidebar at boot, and open collections are restored.
  activation: ['startup'],
  workers: {
    'http-worker': 'main/http.worker.ts',
    'http-scripts-worker': 'main/scripts/http-scripts.worker.ts',
    'http-mock-worker': 'main/mock/http-mock.worker.ts'
  },
  localTables: HTTP_LOCAL_TABLES,
  ipc: { prefixes: ['http:'] },
  documentKinds: [COLLECTION_TYPE],
  connectionKinds: [
    {
      id: HTTP_CONNECTION_KIND,
      label: 'HTTP environment',
      blurb: 'Base URL, variables & secrets',
      family: 'remote',
      order: 30
    }
  ]
};
