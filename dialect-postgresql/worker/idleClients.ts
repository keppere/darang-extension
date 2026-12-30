import type { Pool } from 'pg';

/** How many databases may keep idle connections: the ones a user goes back and forth between. */
export const MAX_IDLE_DATABASES = 4;

type IdlePool = Pick<Pool, 'idleCount' | 'connect'>;

/**
 * Closes the idle connections of all but the databases used last. The search index reads every database of a server, and a
 * connection left behind in each would use up `max_connections` (100 by default) for everyone. `pools` is in the order of
 * use, the last one at the end. A pool stays usable: it opens a connection when it is asked again.
 */
export async function closeIdleClients(pools: Iterable<IdlePool>): Promise<void> {
  const unused = [...pools].slice(0, -MAX_IDLE_DATABASES);
  await Promise.all(
    unused.map(async pool => {
      // As many as are idle now: in a pool that is in use others become idle meanwhile.
      for (let left = pool.idleCount; left > 0 && pool.idleCount > 0; left--) {
        (await pool.connect()).release(true);
      }
    })
  );
}
