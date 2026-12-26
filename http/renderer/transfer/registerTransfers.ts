import { Download } from 'lucide-react';
import type { RendererContext } from '@host/renderer/lifecycle';
import { IMPORT_LAUNCHER_ID } from '@ext/http/shared/launcherIds';
import { openImport } from './import.store';
import { TransferDialogs } from './TransferDialogs';

/** Import from anywhere, and the dialogs of import and export. */
export function registerTransfers(ctx: RendererContext): void {
  ctx.appEffects.register(TransferDialogs);
  ctx.launcherApps.register({
    id: IMPORT_LAUNCHER_ID,
    title: 'Import HTTP Requests',
    subtitle: 'A collection, an environment or a cURL command',
    keywords: ['import', 'http', 'collection', 'environment', 'curl', 'api', 'requests', 'json'],
    icon: Download,
    onOpen: () => openImport()
  });
}
