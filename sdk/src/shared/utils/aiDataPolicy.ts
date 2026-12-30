// What the assistant may send to a model provider — the one definition, used by the main process to
// enforce it and by the settings screen to explain it.
//
// Locality is decided by provider TYPE, never by URL shape: OmniRoute, LiteLLM and corporate
// gateways answer on a loopback or private address and forward to the cloud.

import type { RemoteKindId } from '@host/shared/kinds/core';
import type { AIDataPolicy, AIProviderConnection, AISettings } from '../types/ai.types';

export const AI_DATA_POLICIES: { id: AIDataPolicy; label: string; description: string }[] = [
  {
    id: 'schema-only',
    label: 'Schema only',
    description:
      'Table and column names, types and keys, plus the SQL you have open. No row values, no query history.'
  },
  {
    id: 'schema+samples',
    label: 'Schema + sample rows',
    description: 'Adds a few example rows so the assistant can see what values look like.'
  },
  {
    id: 'full',
    label: 'Full',
    description:
      'Also lets the assistant run read-only queries and read their results. Values are sent as they are, with no secrets masked.'
  }
];

const RANK: Record<AIDataPolicy, number> = { 'schema-only': 0, 'schema+samples': 1, full: 2 };

const isPolicy = (value: unknown): value is AIDataPolicy =>
  value === 'schema-only' || value === 'schema+samples' || value === 'full';

/**
 * `dataPolicy` as stored or received: only the three known values, ids that are non-empty strings.
 * Main enforces this as policy, so anything else (a hand edit, a newer build's value, a bad import) is
 * dropped rather than trusted. A dropped entry falls back to the default for its kind, which is the
 * narrowest one for hosts and clusters.
 */
export function sanitiseDataPolicy(raw: unknown): AISettings['dataPolicy'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const source = raw as { default?: unknown; byConnection?: unknown; byProvider?: unknown };
  const out: NonNullable<AISettings['dataPolicy']> = {};
  if (isPolicy(source.default)) out.default = source.default;
  if (
    source.byConnection &&
    typeof source.byConnection === 'object' &&
    !Array.isArray(source.byConnection)
  ) {
    // No prototype while filling: an id such as `__proto__` is then just a key.
    const kept: Record<string, AIDataPolicy> = Object.create(null);
    for (const [id, value] of Object.entries(source.byConnection)) {
      if (id && id !== '__proto__' && isPolicy(value)) kept[id] = value;
    }
    if (Object.keys(kept).length > 0) out.byConnection = { ...kept };
  }
  if (
    source.byProvider &&
    typeof source.byProvider === 'object' &&
    !Array.isArray(source.byProvider)
  ) {
    const keptProviders: Record<
      string,
      { default?: AIDataPolicy; byConnection?: Record<string, AIDataPolicy> }
    > = Object.create(null);
    for (const [providerId, providerScope] of Object.entries(source.byProvider)) {
      if (
        !providerId ||
        providerId === '__proto__' ||
        !providerScope ||
        typeof providerScope !== 'object' ||
        Array.isArray(providerScope)
      ) {
        continue;
      }
      const scopeSource = providerScope as { default?: unknown; byConnection?: unknown };
      const scopeOut: { default?: AIDataPolicy; byConnection?: Record<string, AIDataPolicy> } = {};
      if (isPolicy(scopeSource.default)) scopeOut.default = scopeSource.default;
      if (
        scopeSource.byConnection &&
        typeof scopeSource.byConnection === 'object' &&
        !Array.isArray(scopeSource.byConnection)
      ) {
        const keptConn: Record<string, AIDataPolicy> = Object.create(null);
        for (const [id, value] of Object.entries(scopeSource.byConnection)) {
          if (id && id !== '__proto__' && isPolicy(value)) keptConn[id] = value;
        }
        if (Object.keys(keptConn).length > 0) scopeOut.byConnection = { ...keptConn };
      }
      if (Object.keys(scopeOut).length > 0) {
        keptProviders[providerId] = { ...scopeOut };
      }
    }
    if (Object.keys(keptProviders).length > 0) out.byProvider = { ...keptProviders };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** True when the provider runs on the user's own machine (LM Studio, Ollama) or is marked local. */
export function isLocalProvider(
  connection: Pick<AIProviderConnection, 'provider' | 'local'>
): boolean {
  return (
    !!connection.local || connection.provider === 'lmstudio' || connection.provider === 'ollama'
  );
}

/**
 * What a provider is given when the user has not chosen: everything for a model on their machine, only the
 * schema for a third party. It is a default, not a limit: the user may raise any connection for any provider
 * (Settings > AI assistant > Permissions), which is the approval for rows to leave the machine.
 */
export function defaultPolicyFor(
  connection: Pick<AIProviderConnection, 'provider' | 'local'>
): AIDataPolicy {
  return isLocalProvider(connection) ? 'full' : 'schema-only';
}

export const narrowerPolicy = (a: AIDataPolicy, b: AIDataPolicy): AIDataPolicy =>
  RANK[a] <= RANK[b] ? a : b;

/** What kind of connection a policy is asked about. Remote hosts and clusters follow their own rule. */
export type PolicyKind = 'database' | RemoteKindId;

/**
 * The policy for data that belongs to `connectionId`, sent through `provider`.
 *
 * Databases: the user's setting (per connection, else the default), else the provider's default
 * (`schema-only` for a third party). The user may raise a connection for any provider.
 *
 * An extension kind's items (remote hosts, clusters): exactly `byConnection[id]`, `schema-only` when it was never
 * set; the global default and the provider's default do not apply. Their content (file bodies, command output, logs,
 * resource YAML) is only ever read after the user raised THAT host or cluster by name, so a cloud
 * model gets it only on an explicit, per-connection decision. The global `default` is about
 * databases and is ignored here.
 */
export function resolveDataPolicy(
  settings: Pick<AISettings, 'dataPolicy'>,
  provider: Pick<AIProviderConnection, 'provider' | 'local'> & { id?: string },
  connectionId?: string,
  kind: PolicyKind = 'database'
): AIDataPolicy {
  // A stored value that is not one of the three (a settings file this build did not write) counts as the
  // narrowest, never as the widest.
  if (isLocalProvider(provider)) {
    const byConnection = connectionId
      ? settings.dataPolicy?.byConnection?.[connectionId]
      : undefined;
    if (kind !== 'database') {
      return byConnection === undefined
        ? 'schema-only'
        : isPolicy(byConnection)
          ? byConnection
          : 'schema-only';
    }
    const configured = byConnection ?? settings.dataPolicy?.default;
    if (configured === undefined) return defaultPolicyFor(provider);
    return isPolicy(configured) ? configured : 'schema-only';
  }

  // Third-party provider: reads ONLY byProvider[provider.id].
  // The top-level default / byConnection are never used for a third party.
  // A third party without an id (should not happen) gets schema-only.
  if (!provider.id) return 'schema-only';
  const scope = settings.dataPolicy?.byProvider?.[provider.id];
  if (!scope) return 'schema-only';
  const byConnection = connectionId ? scope.byConnection?.[connectionId] : undefined;
  if (kind !== 'database') {
    return byConnection === undefined
      ? 'schema-only'
      : isPolicy(byConnection)
        ? byConnection
        : 'schema-only';
  }
  const configured = byConnection ?? scope.default;
  if (configured === undefined) return 'schema-only';
  return isPolicy(configured) ? configured : 'schema-only';
}

/**
 * Whether a policy lets the CONTENT of a remote host or cluster reach the model (file bodies, command
 * output, logs, resource YAML or describe text). Metadata (names, listings, stats, monitor samples,
 * resource lists and status, events, metrics, RBAC answers) needs no policy.
 */
export const allowsContent = (policy: AIDataPolicy): boolean =>
  policy === 'schema+samples' || policy === 'full';

/** How the settings screen and the assistant name each level for a remote host or a cluster. */
export const REMOTE_POLICY_LABEL: Record<AIDataPolicy, string> = {
  'schema-only': 'Metadata only',
  'schema+samples': 'Excerpts',
  full: 'Everything'
};

/** The most bytes of one content result (a file, a log, command output) a policy lets through. */
export const CONTENT_CAP_BYTES: Record<AIDataPolicy, number> = {
  'schema-only': 0,
  'schema+samples': 8 * 1024,
  full: 64 * 1024
};

export const policyRank = (policy: AIDataPolicy): number => RANK[policy];

/**
 * The provider that will actually answer: the active connection, else the first one, else the
 * legacy single-provider setting. Mirrors the main process so the settings screen explains what is
 * really enforced.
 */
export function activeProviderInfo(
  settings: Pick<AISettings, 'connections' | 'activeConnectionId' | 'provider'>
): Pick<AIProviderConnection, 'id' | 'provider' | 'local' | 'name'> {
  const conns = settings.connections ?? [];
  const found =
    conns.find(c => c.id === settings.activeConnectionId) ??
    conns.find(c => c.provider === settings.provider) ??
    conns[0];
  return (
    found ?? {
      id: settings.provider ?? 'lmstudio',
      provider: settings.provider ?? 'lmstudio',
      name: settings.provider ?? 'lmstudio'
    }
  );
}

/** Quoted phrases a server puts in messages that name a clause, not a value ("… in 'field list'"). */
const CLAUSE_NAMES = new Set([
  'field list',
  'where clause',
  'order clause',
  'group statement',
  'having clause',
  'on clause'
]);

/** The end of the object that opens at `start`, or of the text when the message was cut off inside it. */
function objectEnd(text: string, start: number): number {
  let depth = 0;
  let quote = '';
  for (let at = start; at < text.length; at++) {
    const char = text[at];
    if (quote) {
      if (char === '\\') at++;
      else if (char === quote) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return at + 1;
  }
  return text.length;
}

/** `dup key: { email: "a@b.com" }`: a server that stores objects repeats them whole. */
function withoutObjects(text: string): string {
  let out = '';
  let from = 0;
  for (let open = text.indexOf('{'); open >= 0; open = text.indexOf('{', from)) {
    out += `${text.slice(from, open)}{<values>}`;
    from = objectEnd(text, open);
  }
  return out + text.slice(from);
}

/**
 * Remove values from a database error before it goes to a model. Errors repeat row data:
 * e.g. `DETAIL: Key (email)=(a@b.com) already exists` and `Failing row contains (7, null,
 * a@b.com)`, `Duplicate entry 'a@b.com'`, SQL Server `converting the varchar value 'John'`
 * and `The duplicate key value is (5)`. Names stay, so the model can still repair a wrong column;
 * values go. Best effort by design — the strong guarantee under `schema-only` is that no tool the
 * model can call returns rows.
 */
export function sanitizeErrorText(text: string): string {
  return withoutObjects(text)
    .replace(
      /(\bpars(?:e|ing) (?:number|date|date string|objectid)\s+)(['"]).*?\2/gi,
      "$1'<value>'"
    )
    .replace(/Failing row contains \([^)]*\)/gi, 'Failing row contains (<values>)')
    .replace(/(duplicate key value is) \([^)]*\)/gi, '$1 (<value>)')
    .replace(/\(([^()]*)\)=\(([^)]*)\)/g, '($1)=(<value>)')
    .replace(
      /(Duplicate entry|Incorrect \w+ value:|Data too long for column[^:]*:?)\s*'[^']*'/gi,
      "$1 '<value>'"
    )
    .replace(/(\bvalue\s+)'[^']*'/gi, "$1'<value>'")
    .replace(/(for type [\w ]+):\s*"[^"]*"/gi, '$1: "<value>"')
    .replace(/(for type [\w ]+):\s*'[^']*'/gi, "$1: '<value>'")
    .replace(/'([^']*)'/g, (match, inner: string) =>
      /^[A-Za-z_][\w.$]*$/.test(inner) || inner === '<value>' || CLAUSE_NAMES.has(inner)
        ? match
        : "'<value>'"
    );
}
