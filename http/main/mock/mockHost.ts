import { errorCode, errorMessage } from '@shared/utils/errors';
import type { MockCommand, MockLogEntry, MockMessage } from '@ext/http/shared/mock/mock.types';
import { MAX_MOCK_LOG } from '@ext/http/shared/mock/mockLimits';
import { startMockServer, type MockServer } from './mockServer';

/** A front end in a loop can send thousands of requests a second, and main only keeps the last ones. */
const REPORT_INTERVAL_MS = 200;

interface Hosted {
  /** The server, or `undefined` when it could not start. */
  readonly starting: Promise<MockServer | undefined>;
  entries: Omit<MockLogEntry, 'id'>[];
  timer?: NodeJS.Timeout;
}

/** The servers of this process, by main's commands. */
export function createMockHost(post: (message: MockMessage) => void) {
  const servers = new Map<number, Hosted>();

  function report(serverId: number, hosted: Hosted): void {
    clearTimeout(hosted.timer);
    hosted.timer = undefined;
    const { entries } = hosted;
    hosted.entries = [];
    if (entries.length > 0) post({ type: 'requests', serverId, entries });
  }

  async function stop(serverId: number, problem?: string): Promise<void> {
    const hosted = servers.get(serverId);
    if (!hosted) return;
    servers.delete(serverId);
    await (await hosted.starting)?.close();
    report(serverId, hosted);
    post({ type: 'stopped', serverId, problem });
  }

  async function start({
    serverId,
    port,
    settings
  }: Extract<MockCommand, { type: 'start' }>): Promise<void> {
    const starting = startMockServer(port, settings, {
      onRequest(entry) {
        hosted.entries.push(entry);
        if (hosted.entries.length > MAX_MOCK_LOG) hosted.entries.shift();
        hosted.timer ??= setTimeout(() => report(serverId, hosted), REPORT_INTERVAL_MS);
      },
      onFailure: problem => void stop(serverId, problem)
    });
    const hosted: Hosted = { starting: starting.catch(() => undefined), entries: [] };
    servers.set(serverId, hosted);
    try {
      const server = await starting;
      post({ type: 'started', serverId, port: server.port });
    } catch (err) {
      servers.delete(serverId);
      post({
        type: 'start-failed',
        serverId,
        code: errorCode(err),
        message: errorMessage(err)
      });
    }
  }

  return async function handle(command: MockCommand): Promise<void> {
    switch (command.type) {
      case 'start':
        return start(command);
      case 'update':
        (await servers.get(command.serverId)?.starting)?.update(command.settings);
        return;
      case 'stop':
        return stop(command.serverId);
      default:
        command satisfies never;
    }
  };
}
