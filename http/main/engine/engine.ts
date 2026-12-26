import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import type { Logger } from '@shared/utils/logger';
import { CookieJar } from '@ext/http/shared/cookieJar';
import type { HttpAsk } from '@ext/http/shared/send.types';
import { FolderDesk } from '../folder/folderDesk';
import { Conversations } from '../conversations';
import { BodyStore } from './bodyStore';
import type {
  EngineCall,
  EngineCalls,
  EngineCommand,
  EngineMessage,
  EngineOutcome,
  EngineRequest
} from './protocol';
import { KnownSecrets } from './knownSecrets';
import { LiveDesk } from './live/liveDesk';
import { readDataFile } from './readDataFile';
import { RequestQueue } from './requestQueue';
import type { Trust } from './secureContext';
import { sendRequest } from './sendRequest';
import { TransferDesk } from './transferDesk';
import { createTunnelClient } from './tunnels';

export interface EngineDeps {
  post(message: EngineMessage): void;
  trust: Trust;
  log: Logger;
}

/** What the worker does with each command, apart from the process it runs in. */
export function createHttpEngine({ post, trust, log }: EngineDeps) {
  const queue = new RequestQueue();
  const tunnels = createTunnelClient(post);
  const sends = new Conversations<EngineOutcome>();
  const live = new LiveDesk(notice => post({ type: 'live', ...notice }));
  const transfers = new TransferDesk();
  const folders = new FolderDesk(log);
  let bodies: BodyStore | undefined;

  /** In memory only: cookies are gone when the app closes. */
  const jars = new Map<string, CookieJar>();
  const jarOf = (id: string): CookieJar => {
    const jar = jars.get(id) ?? new CookieJar();
    jars.set(id, jar);
    return jar;
  };

  const store = (): BodyStore => {
    if (!bodies) throw new Error('The engine has not started.');
    return bodies;
  };

  function start(sendId: string, request: EngineRequest): Promise<EngineOutcome> {
    const deps = { bodies: store(), queue, trust, tunnels, jarOf, live };
    return sends.start(sendId, async ({ signal, ask }): Promise<EngineOutcome> => {
      try {
        const isAllowed = async (question: HttpAsk) => (await ask(question)).isAllowed;
        const outcome = await sendRequest(request, deps, { id: sendId, signal, ask: isAllowed });
        if (outcome.kind !== 'reply') live.drop(sendId);
        return outcome;
      } catch (err) {
        live.drop(sendId);
        if (signal.aborted) return { kind: 'cancelled' };
        return { kind: 'failed', message: errorMessage(err), hops: [] };
      }
    });
  }

  async function run(call: EngineCall): Promise<EngineCalls[keyof EngineCalls]['result']> {
    switch (call.method) {
      case 'send':
        return start(call.params.sendId, call.params.request);
      case 'answer':
        return sends.answer(call.params.sendId, { isAllowed: call.params.isAllowed });
      case 'read':
        return store().readText(call.params.replyId, call.params.start, call.params.length);
      case 'open-view':
        return store().openView(call.params.replyId, call.params.view);
      case 'read-table':
        return store().readTable(call.params.replyId, call.params.path);
      case 'index':
        return store().index(call.params.id, call.params.from);
      case 'search':
        return store().search(call.params.id, call.params.from, call.params.query);
      case 'read-bytes':
        return store().readBytes(call.params.replyId, call.params.maxBytes);
      case 'read-raw':
        return store().readRaw(call.params.replyId);
      case 'read-text':
        return store().readWholeText(call.params.replyId);
      case 'hide-in-body':
        live.hide(call.params.replyId, new KnownSecrets(call.params.secrets).hide);
        return store().hide(call.params.replyId, call.params.secrets);
      case 'live-read':
        return live.read(call.params.liveId, call.params.from);
      case 'live-text':
        return live.readText(call.params.liveId, call.params.entryId);
      case 'live-send': {
        const { liveId, message, ...options } = call.params;
        return live.send(liveId, message, options);
      }
      case 'copy':
        return store().copyTo(call.params.replyId, call.params.destination);
      case 'cookies':
        return jars.get(call.params.jarId)?.list(Date.now()) ?? [];
      case 'cookie-value':
        return jars.get(call.params.jarId)?.reveal(call.params.cookieId);
      case 'import-read':
        return transfers.read(call.params.importId, call.params.source);
      case 'import-secrets':
        return transfers.secrets(call.params.importId);
      case 'import-take':
        return transfers.take(call.params.importId, call.params.names);
      case 'import-forget':
        return transfers.forget(call.params.importId);
      case 'export-check':
        return transfers.check(call.params.content);
      case 'read-data':
        return readDataFile(call.params.path);
      case 'export-write':
        return transfers.write(call.params.content, call.params.name, call.params.path);
      case 'folder-inspect':
        return folders.inspect(call.params.root);
      case 'folder-plan':
        return folders.plan(call.params);
      case 'folder-write':
        return folders.write(call.params.planId, call.params.acceptedSecrets);
      case 'folder-take':
        return folders.take(call.params.planId);
      case 'folder-settled':
        return folders.settled(call.params.planId);
      default:
        return call satisfies never;
    }
  }

  return async function handle(command: EngineCommand): Promise<void> {
    switch (command.type) {
      case 'start':
        bodies = new BodyStore(command.bodyFolder, log, (path, isDone) =>
          post({ type: 'partial-file', path, isDone })
        );
        return;
      case 'cancel':
        sends.cancel(command.sendId);
        return;
      case 'live-stop':
        live.stop(command.liveId);
        return;
      case 'discard':
        live.forgetReplies(command.replyIds);
        await bestEffort(store().discard(command.replyIds), 'remove replies', log);
        return;
      case 'tunnel':
        tunnels.onAnswer(command);
        return;
      case 'forget-cookies':
        if (command.cookieId === undefined) jars.delete(command.jarId);
        else jars.get(command.jarId)?.remove(command.cookieId);
        return;
      case 'call':
        try {
          post({ id: command.id, ok: true, result: await run(command) });
        } catch (err) {
          post({ id: command.id, ok: false, message: errorMessage(err) });
        }
        return;
      default:
        command satisfies never;
    }
  };
}
