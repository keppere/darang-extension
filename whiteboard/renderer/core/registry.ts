export interface DefinitionRegistry<T> {
  register(definition: T): void;
  get(id: string): T | undefined;
  require(id: string): T;
  has(id: string): boolean;
  list(): readonly T[];
  clear(): void;
}

/** Shared registry implementation for elements, tools and actions; rejects empty or duplicate ids. */
export function createDefinitionRegistry<T>(
  kind: string,
  getId: (definition: T) => string
): DefinitionRegistry<T> {
  const entries = new Map<string, T>();

  return {
    register(definition) {
      const id = getId(definition);
      if (id.length === 0) {
        throw new Error(`${kind} id must be a non-empty string`);
      }
      if (entries.has(id)) {
        throw new Error(`Duplicate ${kind} id: "${id}"`);
      }
      entries.set(id, definition);
    },
    get(id) {
      return entries.get(id);
    },
    require(id) {
      const found = entries.get(id);
      if (!found) {
        throw new Error(`Unknown ${kind} id: "${id}"`);
      }
      return found;
    },
    has(id) {
      return entries.has(id);
    },
    list() {
      return Array.from(entries.values());
    },
    clear() {
      entries.clear();
    }
  };
}
