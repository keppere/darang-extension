// The DB worker's half of a database tunnel (docs/EXTENSIONS_PLAN.md §3.7): a provider whose tunnel the worker opens
// itself lists its opener module in its manifest's `dbTunnelOpeners`, which the worker imports from the package.

/** A tunnel the DB worker opened for one connection. */
export interface WorkerDbTunnel {
  /** Where the adapter connects instead of the server (a private socket or pipe). */
  socketPath: string;
  close(): void;
  /** A driver error, reworded when this tunnel is what failed (the error itself otherwise). */
  explainFailure(err: unknown): unknown;
}

/** Opens a tunnel from what the provider resolved in main. `spec` crossed a process: the opener checks its shape. */
export type WorkerTunnelOpener = (spec: unknown) => Promise<WorkerDbTunnel>;
