// ──────────────────────────────────────────────
// mongoRunKiller.ts: ends runs on the server, over connections apart from the ones the runs use.
//
// A replica set member kills only what runs on itself, and nothing tells which member the driver chose. So a kill goes to
// every server the driver sees. That is safe: until each has answered, the session belongs to the stopped run alone.
// ──────────────────────────────────────────────

import {
  MongoServerError,
  type Document,
  type MongoClient,
  type ServerSessionId,
  type TopologyDescriptionChangedEvent
} from 'mongodb';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/worker/log';
import type { MongoClientSettings } from './mongoClientOptions';
import type { MongoKillReply, MongoRunKiller } from './mongoRuns';

const log = rootLog.child('mongodb-stop');

/** Shorter than the client's own time limit, so that a slow server answers with an error rather than not at all. */
const KILL_MAX_TIME_MS = 3_000;

/** The servers that can run an operation, by address, kept up to date from the moment `client` connects. */
export function trackMongoServers(client: MongoClient): () => readonly string[] {
  let addresses: readonly string[] = [];
  client.on('topologyDescriptionChanged', ({ newDescription }: TopologyDescriptionChangedEvent) => {
    addresses = [...newDescription.servers.values()]
      .filter(server => server.isDataBearing)
      .map(server => server.address);
  });
  return () => addresses;
}

export class MongoServerKiller implements MongoRunKiller {
  private readonly clients = new Map<string, MongoClient>();
  private isClosed = false;

  constructor(
    private readonly servers: () => readonly string[],
    private readonly settingsFor: (address: string) => MongoClientSettings,
    private readonly createClient: (settings: MongoClientSettings) => MongoClient
  ) {}

  async killSession(id: ServerSessionId): Promise<MongoKillReply> {
    const replies = await this.onEveryServer(client =>
      client.db('admin').command({ killSessions: [id], maxTimeMS: KILL_MAX_TIME_MS })
    );
    if (replies.length === 0 || replies.includes('unanswered')) return 'unanswered';
    return replies.includes('refused') ? 'refused' : 'killed';
  }

  async killByComment(comment: string): Promise<void> {
    await this.onEveryServer(async client => {
      const admin = client.db('admin');
      const operations = await admin
        .aggregate(
          [
            // Without `localOps` a router asks for a privilege an ordinary user does not have.
            { $currentOp: { allUsers: false, localOps: true } },
            {
              $match: {
                $or: [
                  { 'command.comment': comment },
                  { 'cursor.originatingCommand.comment': comment }
                ]
              }
            },
            { $project: { opid: 1 } }
          ],
          { maxTimeMS: KILL_MAX_TIME_MS }
        )
        .toArray();
      return Promise.all(operations.map(({ opid }) => admin.command({ killOp: 1, op: opid })));
    });
  }

  async close(): Promise<void> {
    this.isClosed = true;
    const clients = [...this.clients.values()];
    this.clients.clear();
    await Promise.all(
      clients.map(client => bestEffort(client.close(), 'close a MongoDB stop client', log))
    );
  }

  private onEveryServer(
    send: (client: MongoClient) => Promise<Document | Document[]>
  ): Promise<MongoKillReply[]> {
    if (this.isClosed) return Promise.resolve([]);
    return Promise.all(
      this.servers().map(async (address): Promise<MongoKillReply> => {
        try {
          await send(this.clientFor(address));
          return 'killed';
        } catch (err) {
          const isAnswer = err instanceof MongoServerError;
          log.debug('A server did not stop an operation', {
            error: isAnswer ? (err.codeName ?? err.code) : err instanceof Error ? err.name : 'error'
          });
          return isAnswer ? 'refused' : 'unanswered';
        }
      })
    );
  }

  private clientFor(address: string): MongoClient {
    const known = this.clients.get(address);
    if (known) return known;
    const client = this.createClient(this.settingsFor(address));
    this.clients.set(address, client);
    return client;
  }
}
