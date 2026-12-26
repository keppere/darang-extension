interface ConnectionSecretRow {
    connectionId: string;
    name: string;
    sealedPayload: string;
}
/**
 * Secrets of a saved connection that stay on this device (`connection_secrets`). They follow the master key:
 * `MasterKeyService` re-seals them on a change and clears them on a reset.
 */
declare const ConnectionSecretStore: {
    /** The value, or undefined when there is none, it does not open, or there is no master key. */
    read(userId: string, connectionId: string, name: string): Promise<string | undefined>;
    /** Seals and stores `value`. False when nothing was kept: no master key, or no such live connection of this user. */
    write(userId: string, connectionId: string, name: string, value: string): Promise<boolean>;
    /** Forgets one secret of the connection. */
    remove(userId: string, connectionId: string, name: string): void;
    /** Every sealed row of the user's live connections, for a key change. */
    rowsOf(userId: string): ConnectionSecretRow[];
    /** Puts ciphertext in place, inside the caller's transaction. */
    replaceSealed(rows: readonly ConnectionSecretRow[]): void;
    /** Deletes rows that still hold exactly this ciphertext, so one written since is kept. */
    deleteSealed(rows: readonly ConnectionSecretRow[]): void;
    deleteOrphans(): void;
};

declare function requireUserId(): Promise<string>;

interface EncryptedPayload {
    ciphertext: string;
    iv: string;
    tag: string;
    /** KDF version. Absent ⇒ 1 (legacy unsalted SHA-256). */
    v?: number;
    /** Hex-encoded scrypt salt (16 bytes). Required for v ≥ 2. */
    salt?: string;
}

declare const secretKeyService: {
    getSecretKey(): Promise<string | null>;
    sealKeyCheck(key: string): Promise<string>;
    setSecretKey(key: string): Promise<void>;
    deleteSecretKey(): Promise<boolean>;
    hasSecretKey(): Promise<boolean>;
    /** Seal the sentinel under `key`. Called on every path that stores a key. */
    writeKeyCheck(key: string): Promise<void>;
    /** Save an already-sealed sentinel payload synchronously. */
    saveKeyCheck(sealed: string): void;
    /** The raw stored sentinel string, or null when absent. */
    getKeyCheck(): string | null;
    /** Restore key and sentinel state synchronously on rollback. */
    restoreKeyState(oldKey: string | null, rawCheck: string | null): void;
    /** The stored sentinel, or null when this install predates it / was reset. */
    readKeyCheck(): EncryptedPayload | null;
};

/**
 * Resolves once no rotation is running. Loops because a queued rotation can start in the gap
 * between the lock resolving and the caller continuing; a mutation must never run inside one.
 */
declare function waitForRotation(): Promise<void>;

/** One row to seal and write. `kind` is the `dialect` column. */
interface SealedConnectionWrite {
    id: string;
    name: string;
    kind: string;
    /** The config the row stands for; {@link buildCredentialPayload} picks what is sealed. */
    config: object;
    projectIds: string[];
    /**
     * Decided by the caller, because only the caller knows how to read its own
     * config's host — see shared/utils/localConnection.ts. A local-only row is
     * never pushed, so it is never dirty.
     */
    localOnly: boolean;
}
/** A live (not tombstoned) row, payload still sealed. */
interface SealedConnectionRow {
    id: string;
    name: string;
    dialect: string;
    encryptedPayload: unknown;
    isLocalOnly: number;
    projects: Array<{
        id: string;
        name: string;
    }>;
    /**
     * The ciphertext exactly as stored. A write derived from this row (an upgrade to v2) only lands
     * when the column still holds it, so a concurrent edit is never overwritten with older content.
     */
    rawPayload?: string;
}
interface DecryptedRow<F extends object = Record<string, unknown>> {
    row: SealedConnectionRow;
    fields: F;
}
interface DecryptResult<F extends object = Record<string, unknown>> {
    opened: DecryptedRow<F>[];
    corrupt: SealedConnectionRow[];
}
/** Which rows a listing covers: only one kind, or everything but one kind. */
type KindFilter = {
    only: string;
} | {
    except: string | readonly string[];
};
/**
 * The seal-and-write half of a connection's lifecycle, shared by every kind of
 * row the `connections` table holds (database connections and remote hosts).
 *
 * Kind-specific work — the connection manager's cache, the schema index,
 * connecting — stays in each kind's IPC handler. What lives here is the part
 * that must behave identically for all of them, so a fix to one (a dropped
 * payload field, a missed tombstone) cannot leave the other behind.
 */
declare const SealedConnectionStore: {
    insert(userId: string, secretKey: string, row: SealedConnectionWrite): Promise<void>;
    update(userId: string, secretKey: string, row: SealedConnectionWrite): Promise<void>;
    /**
     * Remove a row: outright when it is local-only (it was never pushed, so there
     * is no cloud delete to wait for and a tombstone would just sit there),
     * otherwise tombstoned for the next push. Never hard-deletes a synced row —
     * the pull re-inserts any row missing locally.
     */
    remove(userId: string, id: string): void;
    /** The user's live rows of the given kinds, with their projects, payload still sealed. */
    list(userId: string, kinds: KindFilter): SealedConnectionRow[];
    /**
     * Open every row's payload asynchronously, isolating any row that fails.
     *
     * A row that fails to open is isolated and returned in `corrupt` (so the caller
     * can mark it `decryptionRequired: true` without blocking valid rows). The
     * result is `null` (key rejected, the locked state) only when rows exist and
     * NONE opens.
     *
     * Local-only rows still on v1 are opportunistically upgraded to v2 right away
     * (isDirty stays 0, updatedAt kept, never pushed). Synced rows are NOT rewritten
     * on read. Fixups of isLocalOnly classification are written scoped by userId.
     */
    decryptAsync<F extends object = Record<string, unknown>>(userId: string, rows: SealedConnectionRow[], secretKey: string, isLocalOnly: (fields: F, row: SealedConnectionRow) => boolean): Promise<DecryptResult<F> | null>;
    /**
     * Re-encrypts legacy v1 payloads of live, synced rows to v2 scrypt.
     *
     * Executes compare-and-swap update keeping `updatedAt` and setting `isDirty = 1`.
     * Does not touch `isDeleted = 1` or `isLocalOnly = 1` rows.
     * Returns the count of upgraded rows. Never throws for a single corrupt row.
     */
    upgradeLegacyRows(userId: string, secretKey: string, _onBeforeWrite?: () => void | Promise<void>): Promise<number>;
};

/** Secrets of a saved connection kept on this device only (a sign-in token). They follow the master key by themselves. */
declare const connectionSecrets: Readonly<Pick<typeof ConnectionSecretStore, 'read' | 'write' | 'remove'>>;
/** Ask for a sync cycle after a local change to a sealed row (debounced by the sync service). */
declare function requestSync(delayMs: number): void;

export { SealedConnectionStore, connectionSecrets, requestSync, requireUserId, secretKeyService, waitForRotation };
export type { SealedConnectionRow };
