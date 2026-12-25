import type { UtilityProcess } from 'electron';
import type { Logger } from '@shared/utils/logger';
import type {
  MockCommand,
  MockLogEntry,
  MockMessage,
  MockSettings,
  MockStart,
  MockState,
  MockStatus
} from '@ext/http/shared/mock/mock.types';
import { MAX_MOCK_LOG, MAX_MOCK_SERVERS } from '@ext/http/shared/mock/mockLimits';

export interface MockDeskDeps {
  fork(): UtilityProcess;
  onChange(collectionId: string): void;
  log: Logger;
}

const ENDED = 'The process of the mock servers ended. Start it again.';

/** The server of one collection. It stays after it ended, for its log. */
interface Mock {
  readonly collectionId: string;
  readonly serverId: number;
  readonly port: number | undefined;
  state: MockState;
  log: MockLogEntry[];
  readonly started: PromiseWithResolvers<void>;
  /** Resolves when its port is free. */
  readonly stopped: PromiseWithResolvers<void>;
  /** The user stopped it. What it still sends changes only its log. */
  isStopping: boolean;
  /** The process knows of it. */
  isPosted: boolean;
  hasEnded: boolean;
}

const isLive = ({ isStopping, hasEnded }: Mock): boolean => !isStopping && !hasEnded;

const stoppedEarly = (): Error => new Error('The mock server was stopped before it began.');

function startProblem(
  { code, message }: Extract<MockMessage, { type: 'start-failed' }>,
  { port }: Mock
): string {
  if (code === 'EADDRINUSE') {
    return `Port ${port} is in use by another program. Choose another one, or none for any free one.`;
  }
  if (code === 'EACCES') return `This computer does not let Darang use port ${port}.`;
  return `The mock server did not start: ${message}`;
}

/** The mock servers and their logs, by collection, in memory only. One process has them all, and ends with the last. */
export class MockDesk {
  /** The latest of each collection. */
  private readonly mocks = new Map<string, Mock>();
  /** Those that have not ended, by server: one that still stops can have a successor. */
  private readonly unended = new Map<number, Mock>();
  private child?: UtilityProcess;
  private nextServerId = 1;
  private nextEntryId = 1;

  constructor(private readonly deps: MockDeskDeps) {}

  status(collectionId: string): MockStatus {
    const mock = this.mocks.get(collectionId);
    return mock ? { state: mock.state, log: mock.log } : { state: { kind: 'off' }, log: [] };
  }

  /** Resolves once it listens, and rejects with why it does not. */
  async start({ collectionId, port, ...settings }: MockStart): Promise<void> {
    const before = this.mocks.get(collectionId);
    if (before && isLive(before)) throw new Error('This mock server is running already.');
    if ([...this.unended.values()].filter(isLive).length >= MAX_MOCK_SERVERS) {
      throw new Error(`${MAX_MOCK_SERVERS} mock servers are running. Stop one of them first.`);
    }
    const mock: Mock = {
      collectionId,
      serverId: this.nextServerId++,
      port,
      state: { kind: 'starting' },
      log: before?.log ?? [],
      started: Promise.withResolvers(),
      stopped: Promise.withResolvers(),
      isStopping: false,
      isPosted: false,
      hasEnded: false
    };
    // It can end while nobody waits for its start yet.
    mock.started.promise.catch(() => undefined);
    this.mocks.set(collectionId, mock);
    this.unended.set(mock.serverId, mock);
    this.deps.onChange(collectionId);
    // The one before can still hold the port that is asked for.
    if (before) await before.stopped.promise;
    if (!isLive(mock)) {
      if (!mock.hasEnded) this.end(mock, { kind: 'off' });
      // It kept the process alive while the one before ended.
      this.endIdleProcess();
      throw stoppedEarly();
    }
    try {
      this.child ??= this.startProcess();
    } catch (err) {
      this.deps.log.error('the mock server process could not be started', err);
      this.end(mock, { kind: 'off' });
      throw new Error('The process of the mock servers did not start.', { cause: err });
    }
    mock.isPosted = true;
    this.post({ type: 'start', serverId: mock.serverId, port, settings });
    await mock.started.promise;
  }

  update(collectionId: string, settings: MockSettings): void {
    const mock = this.mocks.get(collectionId);
    if (mock && isLive(mock)) this.post({ type: 'update', serverId: mock.serverId, settings });
  }

  /** Resolves once its port is free. Its log stays. */
  async stop(collectionId: string): Promise<void> {
    const mock = this.mocks.get(collectionId);
    if (!mock) return;
    if (isLive(mock)) this.beginStop(mock);
    await mock.stopped.promise;
  }

  private beginStop(mock: Mock): void {
    mock.isStopping = true;
    mock.state = { kind: 'off' };
    mock.started.reject(stoppedEarly());
    this.post({ type: 'stop', serverId: mock.serverId });
    this.deps.onChange(mock.collectionId);
  }

  /** Ends all of them at once and forgets their logs: the workspace is another one, or Darang closes. */
  closeAll(): void {
    const { child } = this;
    this.child = undefined;
    const closed = new Set([...this.mocks.values(), ...this.unended.values()]);
    this.mocks.clear();
    for (const mock of closed) {
      mock.isStopping = true;
      this.end(mock, { kind: 'off' });
    }
    child?.kill();
  }

  private end(mock: Mock, state: MockState): void {
    mock.state = state;
    mock.hasEnded = true;
    this.unended.delete(mock.serverId);
    mock.started.reject(stoppedEarly());
    mock.stopped.resolve();
    this.deps.onChange(mock.collectionId);
  }

  private post(command: MockCommand): void {
    this.child?.postMessage(command);
  }

  private startProcess(): UtilityProcess {
    const child = this.deps.fork();
    child.on('message', (message: MockMessage) => {
      if (child === this.child) this.onMessage(message);
    });
    // Without a listener, the event is an uncaught error in main.
    child.on('error', type => this.deps.log.error('the mock server process failed', { type }));
    child.once('exit', code => {
      if (child !== this.child) return;
      this.child = undefined;
      this.deps.log.warn('the mock server process ended', { code });
      for (const mock of [...this.unended.values()]) {
        // One that waits for the port of the one before gets a new process.
        if (!mock.isPosted) continue;
        if (mock.isStopping) this.end(mock, { kind: 'off' });
        else {
          mock.started.reject(new Error(ENDED));
          this.end(mock, { kind: 'ended', message: ENDED });
        }
      }
    });
    // Ending one that has not begun does nothing, and nobody holds it afterwards.
    child.once('spawn', () => {
      if (child !== this.child) child.kill();
    });
    return child;
  }

  private onMessage(message: MockMessage): void {
    const mock = this.unended.get(message.serverId);
    if (!mock) return;
    switch (message.type) {
      case 'started':
        if (mock.isStopping) return;
        mock.state = { kind: 'running', port: message.port };
        mock.started.resolve();
        this.deps.onChange(mock.collectionId);
        return;
      case 'start-failed':
        mock.started.reject(new Error(startProblem(message, mock)));
        this.end(mock, { kind: 'off' });
        this.endIdleProcess();
        return;
      case 'requests': {
        const entries = message.entries.map(entry => ({ ...entry, id: this.nextEntryId++ }));
        // The last ones of a server can come when its successor has the log.
        const shown = this.mocks.get(mock.collectionId) ?? mock;
        shown.log = [...shown.log, ...entries].slice(-MAX_MOCK_LOG);
        this.deps.onChange(mock.collectionId);
        return;
      }
      case 'stopped':
        this.end(
          mock,
          mock.isStopping || message.problem === undefined
            ? { kind: 'off' }
            : { kind: 'ended', message: `The mock server stopped: ${message.problem}` }
        );
        this.endIdleProcess();
        return;
      default:
        message satisfies never;
    }
  }

  private endIdleProcess(): void {
    // One that is stopping still has a port to give back.
    if (this.unended.size > 0) return;
    const { child } = this;
    this.child = undefined;
    child?.kill();
  }
}
