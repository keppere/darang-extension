import { useReducer } from 'react';
import { Button, Dialog, Input, SegmentedControl } from '@host/renderer/ui';
import {
  EMPTY_SEARCH_INDEX_FORM,
  readSearchIndexForm,
  searchIndexFormOf,
  searchIndexFormReducer
} from '@ext/dialect-mongodb/shared/searchIndexForm';
import {
  DEFAULT_SEARCH_INDEX,
  type MongoSearchIndex,
  type MongoSearchIndexOutcome,
  type SearchIndexKind
} from '@ext/dialect-mongodb/shared/searchIndexOps';
import type { MongoCollectionRef } from '../collectionTabs';
import { callMongo } from '../mongo.api';
import { useSubmit } from '../useSubmit';

const KINDS: { value: SearchIndexKind; label: string }[] = [
  { value: 'search', label: 'Search' },
  { value: 'vectorSearch', label: 'Vector Search' }
];

/** A new search index, or with `index` a new definition for that one. */
export function SearchIndexDialog({
  target: { connectionId, database, collection },
  index,
  onClose,
  onSent
}: {
  readonly target: MongoCollectionRef;
  readonly index?: MongoSearchIndex;
  readonly onClose: () => void;
  /** The server took it, or may have. */
  readonly onSent: (outcome: MongoSearchIndexOutcome) => void;
}) {
  const [form, dispatch] = useReducer(
    searchIndexFormReducer,
    index ? searchIndexFormOf(index) : EMPTY_SEARCH_INDEX_FORM
  );
  const { isRunning, error, hasTried, submit, cancel } = useSubmit(onClose);
  const result = readSearchIndexForm(form);
  const problems = hasTried && !result.ok ? result.problems : {};

  const isUnchanged = result.ok && result.request.definitionEjson === index?.definitionEjson;

  const send = () =>
    submit(
      result.ok &&
        (async signal => {
          const target = { database, collection, index: result.request.index };
          const { definitionEjson } = result.request;
          const outcome = index
            ? await callMongo(
                connectionId,
                'mongo.updateSearchIndex',
                { ...target, definitionEjson, previousEjson: index.definitionEjson },
                { signal }
              )
            : await callMongo(
                connectionId,
                'mongo.createSearchIndex',
                { ...target, ...result.request },
                { signal }
              );
          if (outcome.kind === 'failed') throw new Error(outcome.message);
          return outcome;
        }),
      onSent
    );
  const textProps = (field: 'name' | 'definition') => ({
    size: 'sm' as const,
    className: 'font-mono!',
    value: form[field],
    error: problems[field],
    spellCheck: false,
    'data-testid': `mongo-search-index-${field}`,
    onChange: ({ target: { value } }: { target: { value: string } }) =>
      dispatch({ type: 'setText', field, text: value })
  });

  return (
    <Dialog
      isOpen
      size="lg"
      title={index ? `Edit Search Index ${index.name}` : `New Search Index on ${collection}`}
      closeOnOverlayClick={false}
      onClose={cancel}
    >
      <Dialog.Body>
        {!index && (
          <>
            <SegmentedControl
              size="sm"
              ariaLabel="Type of search index"
              value={form.kind}
              options={KINDS}
              onChange={kind => dispatch({ type: 'setKind', kind })}
            />
            <Input
              {...textProps('name')}
              label="Name"
              hint={
                form.kind === 'search'
                  ? `A search that names no index uses "${DEFAULT_SEARCH_INDEX}".`
                  : undefined
              }
            />
          </>
        )}
        <Input {...textProps('definition')} multiline rows={12} label="Definition" />
        <p className="text-text-secondary m-0 text-xs">
          {index
            ? 'The server builds the index again. Searches use the version before until it is ready.'
            : 'The server builds the index after it has taken it. Searches find nothing in it until it is ready.'}
        </p>
        {error && (
          <p role="alert" data-testid="mongo-search-index-error" className="text-error m-0 text-xs">
            {error}
          </p>
        )}
      </Dialog.Body>
      <Dialog.Footer>
        <Button variant="secondary" size="sm" onClick={cancel}>
          {isRunning ? 'Stop' : 'Cancel'}
        </Button>
        <Button
          variant="primary"
          size="sm"
          data-testid={index ? 'mongo-search-index-save' : 'mongo-search-index-create'}
          loading={isRunning}
          disabled={isUnchanged}
          onClick={send}
        >
          {index ? 'Save' : 'Create Search Index'}
        </Button>
      </Dialog.Footer>
    </Dialog>
  );
}
