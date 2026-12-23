import { randomUUID } from 'crypto';
import type { RawKubeconfig } from './kubeconfig';

/**
 * A kubeconfig that was previewed and has not been saved yet.
 *
 * The renderer only ever sees the metadata of its contexts (`kube:import-preview`).
 * The kubeconfig itself, credentials and all, waits here in the main process until the
 * user saves a cluster from it, so the credentials of the contexts they did *not* pick
 * never reach renderer memory.
 */
export interface ImportSession {
  doc: RawKubeconfig;
  /** Chosen from disk (may name files, may be linked) rather than pasted. */
  fromFile: boolean;
  /** Absolute path, for a file import. */
  path?: string;
  baseDir?: string;
  label: string;
}

const DEFAULT_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX = 8;

export class ImportSessions {
  private readonly items = new Map<string, { session: ImportSession; expires: number }>();

  constructor(
    private readonly ttlMs = DEFAULT_TTL_MS,
    private readonly max = DEFAULT_MAX,
    private readonly now: () => number = Date.now
  ) {}

  put(session: ImportSession): string {
    this.prune();
    // The oldest goes first: a Map iterates in insertion order.
    while (this.items.size >= this.max) {
      const oldest = this.items.keys().next().value;
      if (oldest === undefined) break;
      this.items.delete(oldest);
    }
    const handle = randomUUID();
    this.items.set(handle, { session, expires: this.now() + this.ttlMs });
    return handle;
  }

  get(handle: string): ImportSession {
    this.prune();
    const hit = this.items.get(handle);
    if (!hit) throw new Error('That kubeconfig is no longer loaded. Choose or paste it again.');
    return hit.session;
  }

  /** Forget a session once it has been used, so its credentials do not outlive the dialog. */
  drop(handle: string): void {
    this.items.delete(handle);
  }

  private prune(): void {
    const now = this.now();
    for (const [handle, { expires }] of this.items) {
      if (expires <= now) this.items.delete(handle);
    }
  }
}

export const importSessions = new ImportSessions();
