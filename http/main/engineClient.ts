import type { UtilityProcess } from 'electron';
import type { Logger } from '@shared/utils/logger';
import type {
  EngineAnswer,
  EngineCall,
  EngineCalls,
  EngineCommand,
  EngineMessage,
  TunnelAnswer
} from './engine/protocol';
import type { LiveNotice } from './engine/live/liveDesk';
import type { TunnelDesk } from './tunnelDesk';

export interface EngineClient {
  call<M extends keyof EngineCalls>(
    method: M,
    params: EngineCalls[M]['params']
  ): Promise<EngineCalls[M]['result']>;
  cancel(sendId: string): void;
  discard(replyIds: string[]): void;
  /** Ends a live connection well. */
  stopLive(liveId: string): void;
  /** One cookie of an environment, or all of them. */
  forgetCookies(jarId: string, cookieId?: string): void;
  /** Ends the process and everything it was doing. The next call starts a new one. */
  close(): void;
}

export interface EngineClientDeps {
  fork(): UtilityProcess;
  /** A folder for the bodies of one process. It is removed when that process is closed or ends. */
  newBodyFolder(): string;
  /** Removes a file or a folder at once: the app may be quitting, and what is left for later would not happen. */
  remove(path: string): void;
  /** Lends the tunnels one process asks for. */
  openDesk(post: (answer: TunnelAnswer) => void): TunnelDesk;
  /** Hears of an open live connection, and of new entries in its log. */
  onLive(notice: LiveNotice): void;
  log: Logger;
}

interface Waiting {
  resolve(result: EngineAnswer & { ok: true }): void;
  reject(err: Error): void;
}

/** One process, started when it is first needed and again after it ended. */
class EngineProcess {
  private readonly waiting = new Map<number, Waiting>();
  private readonly desk: TunnelDesk;
  private readonly partialFiles = new Set<string>();
  private nextId = 0;

  constructor(
    private readonly child: UtilityProcess,
    private readonly bodyFolder: string,
    private readonly deps: Pick<EngineClientDeps, 'openDesk' | 'remove' | 'onLive'>,
    onExit: (code: number) => void
  ) {
    this.desk = deps.openDesk(answer => this.post({ type: 'tunnel', ...answer }));
    child.on('message', (message: EngineMessage) => {
      if ('type' in message && message.type === 'partial-file') {
        if (message.isDone) this.partialFiles.delete(message.path);
        else this.partialFiles.add(message.path);
        return;
      }
      if ('type' in message && message.type === 'live') {
        const { type: _, ...notice } = message;
        deps.onLive(notice);
        return;
      }
      if ('type' in message) {
        this.desk.onRequest(message);
        return;
      }
      const answer: EngineAnswer = message;
      const caller = this.waiting.get(answer.id);
      this.waiting.delete(answer.id);
      if (answer.ok) caller?.resolve(answer);
      else caller?.reject(new Error(answer.message));
    });
    child.once('exit', code => {
      this.desk.closeAll();
      this.fail('The process that sends requests ended. Try again.');
      this.removeFiles();
      onExit(code);
    });
  }

  post(command: EngineCommand): void {
    this.child.postMessage(command);
  }

  call(call: Omit<EngineCall, 'id' | 'type'>): Promise<EngineAnswer & { ok: true }> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.waiting.set(id, { resolve, reject });
      this.post({ ...call, type: 'call', id } as EngineCall);
    });
  }

  fail(message: string): void {
    for (const { reject } of this.waiting.values()) reject(new Error(message));
    this.waiting.clear();
  }

  kill(): void {
    this.fail('The request was stopped.');
    this.desk.closeAll();
    this.child.kill();
    this.removeFiles();
  }

  /** Also after a kill has done it: the process can have held them until it ended. */
  private removeFiles(): void {
    for (const path of [this.bodyFolder, ...this.partialFiles]) this.deps.remove(path);
  }
}

export function createEngineClient({
  fork,
  newBodyFolder,
  remove,
  openDesk,
  onLive,
  log
}: EngineClientDeps): EngineClient {
  let engine: EngineProcess | undefined;

  function running(): EngineProcess {
    if (engine) return engine;
    const bodyFolder = newBodyFolder();
    const started: EngineProcess = new EngineProcess(
      fork(),
      bodyFolder,
      { openDesk, remove, onLive },
      code => {
        if (engine !== started) return;
        engine = undefined;
        log.warn('the http worker ended', { code });
      }
    );
    started.post({ type: 'start', bodyFolder });
    engine = started;
    return started;
  }

  return {
    async call<M extends keyof EngineCalls>(method: M, params: EngineCalls[M]['params']) {
      const answer = await running().call({ method, params } as Omit<EngineCall, 'id' | 'type'>);
      return answer.result as EngineCalls[M]['result'];
    },
    cancel: sendId => engine?.post({ type: 'cancel', sendId }),
    forgetCookies: (jarId, cookieId) => engine?.post({ type: 'forget-cookies', jarId, cookieId }),
    stopLive: liveId => engine?.post({ type: 'live-stop', liveId }),
    discard: replyIds => engine?.post({ type: 'discard', replyIds }),
    close() {
      const closing = engine;
      engine = undefined;
      closing?.kill();
    }
  };
}
