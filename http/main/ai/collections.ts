import { oneLine, redactSecrets, type AgentToolContext } from '@host/main/aiTools';
import type { HttpCollection, HttpRequestItem } from '@ext/http/shared/collection.types';
import { COLLECTION_TYPE, parseCollection } from '@ext/http/shared/collectionDocument';
import type { HttpSendRequest } from '@ext/http/shared/send.types';
import { resolveItemEnvironment, type ItemEnvironment } from '@ext/http/shared/itemEnvironment';
import { signInOf } from '@ext/http/shared/signIn';

/** Lines of one list for the model. */
export const MAX_LISTED = 200;

export type Read<T> = { ok: true; value: T } | { ok: false; error: string };

export const failed = (error: string): { ok: false; error: string } => ({ ok: false, error });

/** What a tool sends. The environment comes with the access. */
export type Sending = Omit<HttpSendRequest, 'sendId' | 'download' | 'environmentId'> & {
  /** The one that the request or a folder around it names itself. The access refuses any but its own. */
  ownEnvironment: Pick<ItemEnvironment, 'environmentId' | 'source'> | undefined;
};

export function ownEnvironmentOf(
  collection: HttpCollection,
  requestId: string
): Sending['ownEnvironment'] {
  const { environmentId, source } = resolveItemEnvironment(collection, requestId, undefined);
  return source.kind === 'outer' ? undefined : { environmentId, source };
}

export interface SavedCollection {
  id: string;
  name: string;
  collection: HttpCollection;
}

/** The argument every tool about a collection takes. */
export const COLLECTION = {
  collection: {
    type: 'string',
    description: 'The id or name of a collection. Optional when there is only one.'
  }
};

async function readDocuments(ctx: AgentToolContext, documentId?: string) {
  const reply = await ctx.readApp!({
    kind: 'documents',
    documentKind: COLLECTION_TYPE,
    documentId
  });
  return reply.error ? failed(reply.error) : { ok: true as const, value: reply.documents ?? [] };
}

/** A collection by its id or name. Without one: the only one there is. */
export async function readCollection(
  ctx: AgentToolContext,
  wanted: string
): Promise<Read<SavedCollection>> {
  const all = await readDocuments(ctx);
  if (!all.ok) return all;
  const byId = all.value.filter(({ id }) => id === wanted);
  const byName = all.value.filter(({ name }) => name.toLowerCase() === wanted.toLowerCase());
  // A collection can have the id of another one as its name.
  const found = wanted === '' ? all.value : byId.length > 0 ? byId : byName;
  if (found.length !== 1) {
    const names = (found.length > 0 ? found : all.value)
      .slice(0, MAX_LISTED)
      .map(({ id, name }) => `${id} | ${redactSecrets(oneLine(name))}`)
      .join('\n');
    return failed(
      names === ''
        ? 'This workspace has no collection of requests.'
        : `Say which collection, by its id:\n${names}`
    );
  }
  const read = await readDocuments(ctx, found[0].id);
  if (!read.ok) return read;
  const parsed = parseCollection(read.value[0]?.content ?? '');
  if (!parsed.ok) return failed('This version of Darang cannot read that collection.');
  return { ok: true, value: { ...found[0], collection: parsed.collection } };
}

/** A saved request as it is sent, with the sign-in it uses. */
export const sendingOf = (
  { id: collectionId, collection }: SavedCollection,
  { id, name, request, environment }: HttpRequestItem
): Sending => ({
  ownEnvironment: ownEnvironmentOf(collection, id),
  values: environment?.values,
  request: { ...request, auth: signInOf(collection, id) },
  requestId: id,
  collectionVariables: collection.variables,
  collectionId,
  name
});
