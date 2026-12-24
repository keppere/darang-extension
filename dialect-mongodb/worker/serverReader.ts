// ──────────────────────────────────────────────
// serverReader.ts: how the Topology, Insights and Logs & Queries tabs ask the server about itself: in one stoppable run,
// with a time limit for each read, and part by part, since each part needs a privilege of its own.
// ──────────────────────────────────────────────

import { MongoServerError, ReadPreference, type Document, type MongoClient } from 'mongodb';
import {
  partProblem,
  withoutHosts,
  type TopologyPart
} from '@ext/dialect-mongodb/shared/topologyOps';
import type { MongoAdapter } from './MongoAdapter';
import type { MongoRun, MongoRunCallOptions } from './mongoRuns';

/** For each read. A tab may ask again every few seconds. */
const READ_LIMIT_MS = 5_000;

/** A set without a primary is when these tabs are needed most. */
export const readPreference = ReadPreference.primaryPreferred;

export class ServerReader {
  constructor(
    protected readonly client: MongoClient,
    private readonly run: MongoRun
  ) {}

  options(): MongoRunCallOptions {
    return this.run.options();
  }

  /** The driver puts neither the comment nor the time limit into a plain command. */
  command(command: Document, database = 'admin'): Promise<Document> {
    const { session, comment, maxTimeMS } = this.run.options();
    return this.client
      .db(database)
      .command({ ...command, comment, maxTimeMS }, { session, readPreference });
  }

  /** A server's refusal is an answer. A lost connection is not, and neither is a Stop. */
  async part<T>(what: string, needs: string, read: () => Promise<T>): Promise<TopologyPart<T>> {
    try {
      return { kind: 'read', value: await read() };
    } catch (err) {
      if (!(err instanceof MongoServerError)) throw err;
      // Throws when the run was stopped, which the server reports as an error of the read.
      this.run.options();
      return { kind: 'refused', problem: partProblem(err.codeName, what, needs) };
    }
  }
}

/** What fails as a whole is logged on its way to the window, so it must name no host and quote no command. */
export async function readServer<T>(
  adapter: MongoAdapter,
  signal: AbortSignal,
  read: (client: MongoClient, run: MongoRun) => Promise<T>
): Promise<T> {
  try {
    return await adapter.runStoppable(read, { signal, maxTimeMs: READ_LIMIT_MS });
  } catch (err) {
    throw withoutHosts(err);
  }
}
