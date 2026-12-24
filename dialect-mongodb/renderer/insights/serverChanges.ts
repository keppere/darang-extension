// ──────────────────────────────────────────────
// serverChanges.ts: what the Logs & Queries tab asks before it changes the server.
//
// A question names an operation by its id, command, collection and user. Its filter and documents stay in the table.
// ──────────────────────────────────────────────

import { MAX_SLOW_MS, type MongoSetProfilingResult } from '@ext/dialect-mongodb/shared/insightsOps';
import {
  isRouterOperation,
  type ServerOperation
} from '@ext/dialect-mongodb/shared/serverOperations';
import { countText } from '../topology/topologyParts';
import { millisText } from './insightsParts';

export function operationTitle({ name, namespace }: Pick<ServerOperation, 'name' | 'namespace'>) {
  return [name || 'operation', namespace && `on ${namespace}`].filter(Boolean).join(' ');
}

export function stopQuestion(operation: ServerOperation, isRouter: boolean): string {
  const { opId, user, durationMs, isWrite } = operation;
  const who = user ? `, started by ${user}` : '';
  const time = durationMs === undefined ? '' : `, running for ${millisText(durationMs)}`;
  const parts = [
    `Stop operation ${opId} (${operationTitle(operation)}${who}${time})? The program that started it gets an error.`
  ];
  if (isWrite) {
    parts.push('It writes: outside a transaction, what it has already changed stays changed.');
    if (isRouterOperation(opId, isRouter)) {
      parts.push('What the router has already sent to the shards can go on there.');
    }
  }
  return parts.join(' ');
}

/** The threshold in whole milliseconds, or what is wrong with it. */
export function readThreshold(text: string): { slowMs: number } | { problem: string } {
  const slowMs = Number(text.trim());
  const isValid = /^\d+$/.test(text.trim()) && slowMs <= MAX_SLOW_MS;
  return isValid
    ? { slowMs }
    : { problem: `Type a whole number of milliseconds from 0 to ${countText(MAX_SLOW_MS)}.` };
}

export function profilerQuestion(
  { database, slowMs }: { readonly database: string; readonly slowMs: number },
  member: string | undefined
): string {
  const which =
    slowMs === 0 ? 'every operation' : `the operations that take ${slowMs} ms or longer`;
  return [
    `MongoDB will record ${which} in "${database}".`,
    'Each record is one more write, which slows down a busy server, and more so with a low threshold.',
    'The records keep the commands with the values in them, and everyone who may read system.profile here can read those.',
    `The threshold of ${slowMs} ms applies to all databases of this server, and to what its log notes.`,
    member && `Only ${member} is set: each member of the replica set has a profiler of its own.`,
    'It stays on until someone turns it off or the server restarts.'
  ]
    .filter(Boolean)
    .join(' ');
}

const DEFAULT_SLOW_MS = 100;

/** What turning the profiler off did to the threshold, which outlives it. */
export function thresholdNote({ slowMs, isPutBack }: MongoSetProfilingResult): string | undefined {
  const time = `${countText(slowMs)} ms`;
  if (isPutBack) return `The threshold is ${time} again, as it was before.`;
  if (slowMs === DEFAULT_SLOW_MS) return undefined;
  return `The threshold stays at ${time} for all databases of this server, and its log notes every operation that takes longer. Darang cannot tell what it was before, or another database still uses it.`;
}
