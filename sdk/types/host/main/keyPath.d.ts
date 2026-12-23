/**
 * A key path as stored: under the home directory it becomes `~/…` (always with
 * forward slashes), so a host synced from Linux resolves on macOS and Windows,
 * where the same key sits under a different home. Other paths stay as given.
 */
declare function toStoredKeyPath(path: string, home?: string): string;
/** The absolute path a stored key path refers to on this device. */
declare function resolveKeyPath(stored: string, home?: string): string;
/**
 * Read a private key file, refusing anything that isn't a plausibly sized
 * regular file. The path can arrive synced from another device, and reading
 * `/dev/zero`, a FIFO or a directory would hang or exhaust the worker.
 */
declare function readKeyFile(path: string): Promise<Buffer>;
/**
 * A warning when a private key file can be read by other users, as OpenSSH
 * gives ("UNPROTECTED PRIVATE KEY FILE") — though OpenSSH refuses the key,
 * and Darang only warns. Null on Windows, where modes don't say this.
 */
declare function keyFileWarning(path: string, platform?: NodeJS.Platform): Promise<string | null>;

export { keyFileWarning, readKeyFile, resolveKeyPath, toStoredKeyPath };
