import type { UtilityProcess, WebContents } from 'electron';
import type { ExtensionIpc } from '@host/main/ipc';
import { broadcast } from '@host/main/ipcEvents';
import { log as rootLog } from '@host/main/log';
import { MockDesk } from './mockDesk';
import { readCollectionId, readMockSettings, readMockStart } from './readMockRequest';

/** The channels of the mock servers. Answers with what stops all of them. */
export function registerMockHandlers(
  { handle }: ExtensionIpc,
  fork: () => UtilityProcess
): { closeAll(): void } {
  const desk = new MockDesk({
    fork,
    onChange: collectionId => broadcast('http:mock-changed', { collectionId }),
    log: rootLog.child('http-mocks')
  });
  const closeAll = (): void => desk.closeAll();
  const watched = new WeakSet<WebContents>();
  /** A window that was closed or loaded anew has lost the collections it served, and could not keep them in step. */
  const watch = (window: WebContents): void => {
    if (watched.has(window)) return;
    watched.add(window);
    window.on('did-navigate', closeAll);
    window.on('render-process-gone', closeAll);
    window.once('destroyed', closeAll);
  };

  handle('http:mock-start', async (request, { sender }) => {
    const start = readMockStart(request);
    watch(sender);
    await desk.start(start);
  });
  handle('http:mock-update', async request =>
    desk.update(readCollectionId(request), readMockSettings(request))
  );
  handle('http:mock-stop', async request => desk.stop(readCollectionId(request)));
  handle('http:mock-status', async request => desk.status(readCollectionId(request)));
  return { closeAll };
}
