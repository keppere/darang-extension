import type { HttpCollection } from '@ext/http/shared/collection.types';
import { collectionSize, serializeCollection } from '@ext/http/shared/collectionDocument';
import { emptyLists } from '@ext/http/shared/collectionEdits';
import { isReferenceable } from '@ext/http/shared/environmentRules';
import { renameReferences } from '@ext/http/shared/variables';
import { environmentToSave } from './environmentToSave';
import type { ImportedContent, ImportPreview } from './import.types';
import type { ImportDraft } from './importFormats';
import { importNoteText } from './importResult';
import {
  collectionReferences,
  mapCollectionTemplates,
  mapRequestTemplates,
  requestReferences
} from './templates';

/** A file can hold thousands of oddities. Nobody reads on after this many. */
const MAX_NOTES = 50;

const TOO_LARGE_TO_SYNC =
  'This collection is larger than a document Darang can sync. It stays on this device.';

function shownNotes(notes: string[]): string[] {
  if (notes.length <= MAX_NOTES) return notes;
  return [...notes.slice(0, MAX_NOTES), `And ${notes.length - MAX_NOTES} more like these.`];
}

export function previewOf(importId: string, draft: ImportDraft): ImportPreview {
  const notes = draft.notes.map(importNoteText);
  const preview: ImportPreview = {
    importId,
    kind: draft.kind,
    name: draft.name,
    folderCount: 0,
    requestCount: 0,
    variableCount: 0,
    secrets: draft.secrets.map(({ name, value }) => ({ name, hasValue: value !== '' })),
    environments: [],
    notes
  };
  switch (draft.kind) {
    case 'collection': {
      const { items, variables } = draft.collection;
      preview.folderCount = items.filter(({ kind }) => kind === 'folder').length;
      preview.requestCount = items.filter(({ kind }) => kind === 'request').length;
      preview.variableCount = variables.length;
      preview.environments = draft.environments.map(({ name, baseUrl }) => ({ name, baseUrl }));
      for (const server of draft.environments) {
        const saved = environmentToSave({ ...server, secrets: draft.secrets });
        notes.push(...saved.notes.map(note => `${server.name}: ${note}`));
      }
      if (collectionSize(serializeCollection(draft.collection)).state === 'too-large') {
        notes.push(TOO_LARGE_TO_SYNC);
      }
      break;
    }
    case 'request':
      preview.requestCount = 1;
      break;
    case 'environment': {
      const saved = environmentToSave({ ...draft.environment, secrets: draft.secrets });
      preview.variableCount = saved.variables.length;
      preview.secrets = preview.secrets.filter(({ name }) => isReferenceable(name.trim()));
      notes.push(...saved.notes);
      break;
    }
    default:
      draft satisfies never;
  }
  return { ...preview, notes: shownNotes(notes) };
}

/**
 * The names a secret of this import must not be given: those the import defines itself, and those it refers to and
 * leaves to the reader.
 */
export function reservedNamesOf(draft: ImportDraft): string[] {
  if (draft.kind === 'environment') return [];
  const own = new Set(draft.secrets.map(({ name }) => name));
  const names =
    draft.kind === 'collection'
      ? [
          ...draft.collection.variables.map(({ name }) => name.trim()),
          ...collectionReferences(draft.collection)
        ]
      : [...requestReferences(draft.request)];
  return names.filter(name => !own.has(name));
}

/**
 * New ids for the folders and requests. The readers number them, so two imports would hold the same ones, and a file
 * picked for a request is remembered by the request's id.
 */
function withNewIds(collection: HttpCollection, newId: () => string): HttpCollection {
  const ids = new Map(collection.items.map(({ id }) => [id, newId()]));
  return {
    ...collection,
    items: collection.items.map(item => ({
      ...(item.kind === 'request' ? emptyLists() : {}),
      ...item,
      id: ids.get(item.id) ?? item.id,
      ...(item.parentId === undefined ? {} : { parentId: ids.get(item.parentId) })
    }))
  };
}

/** What to save. `names` says what each secret is called now; references to it follow. */
export function contentOf(
  draft: ImportDraft,
  names: ReadonlyMap<string, string>,
  newId: () => string
): ImportedContent {
  const own = new Set(draft.secrets.map(({ name }) => name));
  const changed = new Map(
    [...names].filter(([wished, given]) => own.has(wished) && wished !== given)
  );
  const rename = (template: string): string =>
    changed.size === 0 ? template : renameReferences(template, changed);
  switch (draft.kind) {
    case 'collection': {
      const collection = withNewIds(mapCollectionTemplates(draft.collection, rename), newId);
      return { kind: 'collection', content: serializeCollection(collection) };
    }
    case 'request':
      return { kind: 'request', request: mapRequestTemplates(draft.request, rename) };
    case 'environment':
      throw new Error('An environment is saved with its secrets.');
    default:
      return draft satisfies never;
  }
}
