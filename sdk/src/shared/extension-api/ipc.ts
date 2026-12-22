import type { IpcChannel, IpcRequest } from '@shared/types/ipc.types';
import type { ExtensionManifest } from './extension';

/** The window-message type preload uses to re-post a port event's `MessagePort`s into the page. */
export const EXTENSION_PORT_MESSAGE = 'darang:extension-port';

/** The data of an `EXTENSION_PORT_MESSAGE` window message; the ports ride on the message event. */
export interface ExtensionPortMessage {
  type: typeof EXTENSION_PORT_MESSAGE;
  channel: string;
  payload: unknown;
}

/** Two prefixes overlap when either starts with the other (`kube:` and `kube:agent:` would answer the same channels). */
function overlaps(a: string, b: string): boolean {
  return a.startsWith(b) || b.startsWith(a);
}

/** True when `channel` starts with one of `prefixes`. */
export function channelHasPrefix(prefixes: readonly string[], channel: string): boolean {
  return prefixes.some(prefix => channel.startsWith(prefix));
}

/**
 * Every rule a set of manifests breaks: a prefix that is empty or doesn't end in `:`, overlaps one of
 * `corePrefixes` (what core's own channels use, so an extension can't shadow or answer one) or another extension's,
 * or a port event outside the extension's own prefixes. Empty when they are all fine.
 */
export function ipcManifestProblems(
  manifests: readonly ExtensionManifest[],
  corePrefixes: readonly string[]
): string[] {
  const problems: string[] = [];
  const claimed: { id: string; prefix: string }[] = [];
  for (const manifest of manifests) {
    const ipc = manifest.ipc;
    if (!ipc) continue;
    for (const prefix of ipc.prefixes) {
      if (prefix.length < 2 || !prefix.endsWith(':')) {
        problems.push(`${manifest.id}: prefix "${prefix}" must be non-empty and end in ":"`);
        continue;
      }
      const core = corePrefixes.find(corePrefix => overlaps(prefix, corePrefix));
      if (core) problems.push(`${manifest.id}: prefix "${prefix}" overlaps core prefix "${core}"`);
      const other = claimed.find(entry => overlaps(prefix, entry.prefix));
      if (other) {
        problems.push(
          `${manifest.id}: prefix "${prefix}" overlaps "${other.prefix}" of ${other.id}`
        );
      }
      claimed.push({ id: manifest.id, prefix });
    }
    for (const event of ipc.portEvents ?? []) {
      if (!channelHasPrefix(ipc.prefixes, event)) {
        problems.push(`${manifest.id}: port event "${event}" is outside its own prefixes`);
      }
    }
  }
  return problems;
}

/** A channel whose `req` is `void` takes no argument; every other channel takes exactly its `req`. */
export type IpcInvokeArgs<C extends IpcChannel> =
  IpcRequest<C> extends void ? [] : [req: IpcRequest<C>];
