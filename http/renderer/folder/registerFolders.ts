import { FolderSync } from 'lucide-react';
import type { RendererContext } from '@host/renderer/lifecycle';
import { FOLDER_LAUNCHER_ID } from '@ext/http/shared/launcherIds';
import { openFromFolder } from './folder.store';
import { FolderDialogHost } from './FolderDialogHost';

/** Collections that are kept in a folder of files too. */
export function registerFolders(ctx: RendererContext): void {
  ctx.appEffects.register(FolderDialogHost);
  ctx.launcherApps.register({
    id: FOLDER_LAUNCHER_ID,
    title: 'Open HTTP Collection from Folder',
    subtitle: 'A folder of YAML files, such as one in a Git repository',
    keywords: ['folder', 'http', 'collection', 'yaml', 'git', 'repository', 'open', 'api'],
    icon: FolderSync,
    onOpen: () => void openFromFolder()
  });
}
