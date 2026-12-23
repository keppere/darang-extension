import type { SshHostConfig } from '@ext/ssh/shared/types';

/** Longest jump chain a host may have — the worker follows no more than this. */
export const MAX_JUMPS = 4;

/**
 * `host` with its jump host chain (ProxyJump) attached as nested `jump`
 * configs, opened with `open`. Refuses a chain that leads back to a host
 * already on it, runs longer than {@link MAX_JUMPS}, or names a host that no
 * longer exists — each with a message the user can act on.
 */
export function resolveJumps(
  host: SshHostConfig,
  open: (id: string) => SshHostConfig | null
): SshHostConfig {
  const seen = new Set([host.id]);
  let current = host;
  for (let depth = 0; current.jumpHostId; depth++) {
    if (depth >= MAX_JUMPS) {
      throw new Error(`${host.name} goes through more than ${MAX_JUMPS} jump hosts.`);
    }
    if (seen.has(current.jumpHostId)) {
      throw new Error(`${host.name}'s jump hosts lead back to themselves.`);
    }
    const jump = open(current.jumpHostId);
    if (!jump) throw new Error(`The jump host for ${current.name} no longer exists.`);
    seen.add(jump.id);
    current.jump = jump;
    current = jump;
  }
  return host;
}

/** The jump hosts in front of `config`, outermost first — the order the worker dials them. */
export function jumpChainOf(config: SshHostConfig): SshHostConfig[] {
  const chain: SshHostConfig[] = [];
  for (let hop = config.jump; hop && chain.length < MAX_JUMPS; hop = hop.jump) chain.unshift(hop);
  return chain;
}

/** The ids of the jump hosts in front of `host`, nearest first. */
export function jumpChainIds(host: SshHostConfig): string[] {
  const ids: string[] = [];
  for (let hop = host.jump; hop; hop = hop.jump) ids.push(hop.id);
  return ids;
}
