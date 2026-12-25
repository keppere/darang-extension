// ──────────────────────────────────────────────
// searchIndexForm.ts: the state of the dialog for a search index, new or not, and the request it makes.
// ──────────────────────────────────────────────

import { readStoredObject } from './formText';
import { readEjson } from './mongoEjson';
import { prettyShellText } from './mongoShellText';
import {
  DEFAULT_SEARCH_INDEX,
  type MongoCreateSearchIndexRequest,
  type MongoSearchIndex,
  type SearchIndexKind
} from './searchIndexOps';

export interface SearchIndexForm {
  readonly kind: SearchIndexKind;
  readonly name: string;
  /** In shell syntax. */
  readonly definition: string;
}

export type SearchIndexFormAction =
  | { readonly type: 'setKind'; readonly kind: SearchIndexKind }
  | { readonly type: 'setText'; readonly field: 'name' | 'definition'; readonly text: string };

const STARTS: Readonly<Record<SearchIndexKind, SearchIndexForm>> = {
  search: {
    kind: 'search',
    name: DEFAULT_SEARCH_INDEX,
    definition: '{\n  mappings: { dynamic: true }\n}'
  },
  vectorSearch: {
    kind: 'vectorSearch',
    name: 'vector_index',
    definition:
      '{\n  fields: [\n    {\n      type: "vector",\n      path: "embedding",\n      numDimensions: 1536,\n' +
      '      similarity: "cosine"\n    }\n  ]\n}'
  }
};

export const EMPTY_SEARCH_INDEX_FORM = STARTS.search;

/** The form of an index that is there. */
export function searchIndexFormOf({
  name,
  kind,
  definitionEjson
}: Pick<MongoSearchIndex, 'name' | 'kind' | 'definitionEjson'>): SearchIndexForm {
  return { name, kind, definition: prettyShellText(readEjson(definitionEjson)) };
}

export function searchIndexFormReducer(
  form: SearchIndexForm,
  action: SearchIndexFormAction
): SearchIndexForm {
  switch (action.type) {
    case 'setKind': {
      const [from, to] = [STARTS[form.kind], STARTS[action.kind]];
      // What the user wrote stays; the rest follows the kind.
      return {
        kind: action.kind,
        name: form.name === from.name ? to.name : form.name,
        definition: form.definition === from.definition ? to.definition : form.definition
      };
    }
    case 'setText':
      return { ...form, [action.field]: action.text };
    default:
      return action satisfies never;
  }
}

const EXAMPLES: Readonly<Record<SearchIndexKind, string>> = {
  search: '{ mappings: { dynamic: true } }',
  vectorSearch: '{ fields: [ { type: "vector", … } ] }'
};

export type SearchIndexFormProblems = Partial<Record<'name' | 'definition', string>>;

export type SearchIndexFormResult =
  | {
      readonly ok: true;
      readonly request: Omit<MongoCreateSearchIndexRequest, 'database' | 'collection'>;
    }
  | { readonly ok: false; readonly problems: SearchIndexFormProblems };

export function readSearchIndexForm(form: SearchIndexForm): SearchIndexFormResult {
  const index = form.name.trim();
  const definition = readStoredObject(form.definition, EXAMPLES[form.kind]);
  const definitionProblem = definition.ok ? 'Write a definition' : definition.problem;
  if (index === '' || !definition.ok || definition.value === undefined) {
    return {
      ok: false,
      problems: {
        ...(index === '' && { name: 'Write a name' }),
        ...((!definition.ok || definition.value === undefined) && { definition: definitionProblem })
      }
    };
  }
  return { ok: true, request: { index, kind: form.kind, definitionEjson: definition.value } };
}
