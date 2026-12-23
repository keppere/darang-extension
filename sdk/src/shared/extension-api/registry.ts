export interface Registration {
  readonly id: string;
}

export interface Disposable {
  dispose(): void;
}

export interface Registry<D extends Registration> {
  register(def: D): Disposable;
  get(id: string): D | undefined;
  list(): readonly D[];
  /** Called after every change to what `list()` returns. Returns what stops listening. */
  subscribe(listener: () => void): () => void;
  /** Bumps on every change to what `list()` returns: a snapshot key for `useSyncExternalStore`. */
  readonly version: number;
}

interface Entry<D> {
  readonly def: D;
}

let allVersion = 0;
const allListeners = new Set<() => void>();

/** Bumps on a change to any registry: a snapshot key for a reader that goes through helpers over several registries. */
export function allRegistriesVersion(): number {
  return allVersion;
}

/** Called after every change to any registry. Returns what stops listening. */
export function subscribeAllRegistries(listener: () => void): () => void {
  allListeners.add(listener);
  return () => {
    allListeners.delete(listener);
  };
}

/**
 * Create a standalone, insertion-ordered registry keyed by `id`.
 */
export function createRegistry<D extends Registration>(name: string): Registry<D> {
  const entries: Entry<D>[] = [];
  const byId = new Map<string, Entry<D>>();
  let version = 0;
  const listeners = new Set<() => void>();
  let snapshot: readonly D[] | undefined;
  const changed = (): void => {
    version++;
    allVersion++;
    snapshot = undefined;
    for (const listener of [...listeners]) listener();
    for (const listener of [...allListeners]) listener();
  };

  const disposeEntry = (entry: Entry<D>): void => {
    const idx = entries.indexOf(entry);
    if (idx === -1) return;
    entries.splice(idx, 1);
    byId.delete(entry.def.id);
    changed();
  };

  return {
    register(def: D): Disposable {
      if (byId.has(def.id)) throw new Error(`${name}: duplicate registration ("${def.id}")`);

      const entry: Entry<D> = { def };
      entries.push(entry);
      byId.set(def.id, entry);
      changed();
      return { dispose: () => disposeEntry(entry) };
    },

    get(id: string): D | undefined {
      return byId.get(id)?.def;
    },

    /** The same array until the registry changes. */
    list(): readonly D[] {
      snapshot ??= entries.map(entry => entry.def);
      return snapshot;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    get version(): number {
      return version;
    }
  };
}
