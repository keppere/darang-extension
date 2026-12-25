import type { ScriptClient } from './scriptClient';

/**
 * A process of its own for the scripts of each collection: code that broke out of its interpreter would find nothing of
 * another collection there.
 */
export class ScriptClients {
  private readonly byOwner = new Map<string, ScriptClient>();

  constructor(private readonly create: () => ScriptClient) {}

  of(ownerId: string): ScriptClient {
    let client = this.byOwner.get(ownerId);
    if (!client) {
      client = this.create();
      this.byOwner.set(ownerId, client);
    }
    return client;
  }

  closeAll(): void {
    for (const client of this.byOwner.values()) client.close();
    this.byOwner.clear();
  }
}
