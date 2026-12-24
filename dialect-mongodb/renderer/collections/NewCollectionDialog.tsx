import { useReducer, type ChangeEvent } from 'react';
import { log as rootLog } from '@host/renderer/log';
import { Button, Dialog, Input, SegmentedControl, Select } from '@host/renderer/ui';
import {
  collectionFormReducer,
  EMPTY_COLLECTION_FORM,
  readCollectionForm,
  type CollectionForm,
  type CollectionFormTexts,
  type CollectionKind
} from '@ext/dialect-mongodb/shared/collectionForm';
import { TIME_SERIES_GRANULARITIES } from '@ext/dialect-mongodb/shared/schemaOps';
import { bestEffort } from '@shared/utils/async';
import { callMongo } from '../mongo.api';
import { useSubmit } from '../useSubmit';
import type { NewCollectionRequest } from './newCollection.store';

const log = rootLog.child('mongo-collections');

const KINDS: { value: CollectionKind; label: string }[] = [
  { value: 'plain', label: 'Collection' },
  { value: 'capped', label: 'Capped' },
  { value: 'timeseries', label: 'Time series' },
  { value: 'view', label: 'View' }
];

const KIND_HINTS: Readonly<Record<CollectionKind, string>> = {
  plain: 'Documents of any shape.',
  capped: 'Keeps to a fixed size: the oldest documents make room for new ones.',
  timeseries: 'Measurements over time, stored together by source and time.',
  view: 'Runs a pipeline over another collection each time it is read. It stores nothing.'
};

const SERVER_CHOICE = 'default';
const GRANULARITIES = [
  { value: SERVER_CHOICE, label: 'Default' },
  ...TIME_SERIES_GRANULARITIES.map(value => ({
    value,
    label: value[0].toUpperCase() + value.slice(1)
  }))
];

interface FieldProps {
  readonly size: 'sm';
  readonly value: string;
  readonly error: string | undefined;
  readonly spellCheck: false;
  readonly 'data-testid': string;
  readonly onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
}

export function NewCollectionDialog({
  request: { connectionId, database, view, onCreated },
  onClose
}: {
  readonly request: NewCollectionRequest;
  readonly onClose: () => void;
}) {
  const [form, dispatch] = useReducer(collectionFormReducer, {
    ...EMPTY_COLLECTION_FORM,
    ...(view && { kind: 'view', ...view })
  });
  const { isRunning, error, hasTried, submit, cancel } = useSubmit(onClose);
  const result = readCollectionForm(form);
  const problems = hasTried && !result.ok ? result.problems : {};

  const create = () =>
    submit(
      result.ok &&
        (signal => {
          const { collection, definition } = result;
          const request = { database, collection, definition };
          return callMongo(connectionId, 'mongo.createCollection', request, { signal });
        }),
      () => {
        onClose();
        void bestEffort(onCreated(), 'showing the new collection', log);
      }
    );
  const fieldProps = (field: keyof CollectionFormTexts): FieldProps => ({
    size: 'sm',
    value: form[field],
    error: problems[field],
    spellCheck: false,
    'data-testid': `mongo-collection-${field}`,
    onChange: event => dispatch({ type: 'setText', field, text: event.target.value })
  });

  return (
    <Dialog
      isOpen
      size="lg"
      title={`${view ? 'Save as View' : 'New Collection'} in ${database}`}
      closeOnOverlayClick={false}
      onClose={cancel}
    >
      <Dialog.Body>
        <Input
          {...fieldProps('name')}
          label="Name"
          autoFocus
          hint={
            view
              ? undefined
              : 'For a new database, name it in the connection and create its first collection here.'
          }
        />
        <div className="flex flex-col gap-1.5">
          {!view && (
            <SegmentedControl
              size="sm"
              ariaLabel="Kind of collection"
              value={form.kind}
              options={KINDS}
              onChange={kind => dispatch({ type: 'setKind', kind })}
            />
          )}
          <p className="text-text-secondary m-0 text-xs">{KIND_HINTS[form.kind]}</p>
        </div>
        <KindFields
          form={form}
          fieldProps={fieldProps}
          onGranularity={value =>
            dispatch({
              type: 'setGranularity',
              granularity: TIME_SERIES_GRANULARITIES.find(known => known === value)
            })
          }
        />
        {error && (
          <p
            role="alert"
            data-testid="mongo-collection-error"
            className="text-error m-0 text-xs wrap-anywhere"
          >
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
          data-testid="mongo-collection-create"
          loading={isRunning}
          onClick={create}
        >
          Create
        </Button>
      </Dialog.Footer>
    </Dialog>
  );
}

function KindFields({
  form,
  fieldProps,
  onGranularity
}: {
  readonly form: CollectionForm;
  readonly fieldProps: (field: keyof CollectionFormTexts) => FieldProps;
  readonly onGranularity: (value: string) => void;
}) {
  switch (form.kind) {
    case 'plain':
      return null;
    case 'capped':
      return (
        <>
          <Input {...fieldProps('sizeMb')} label="Largest size, in MB" inputMode="numeric" />
          <Input
            {...fieldProps('maxDocuments')}
            label="Most documents"
            placeholder="As many as fit"
            inputMode="numeric"
          />
        </>
      );
    case 'timeseries':
      return (
        <>
          <Input
            {...fieldProps('timeField')}
            label="Field with the date"
            placeholder="timestamp"
            className="font-mono!"
          />
          <Input
            {...fieldProps('metaField')}
            label="Field that names the source"
            placeholder="None"
            className="font-mono!"
          />
          <Select
            size="sm"
            label="Time between measurements of one source"
            options={GRANULARITIES}
            value={form.granularity ?? SERVER_CHOICE}
            onChange={event => onGranularity(event.target.value)}
          />
          <Input
            {...fieldProps('expireAfter')}
            label="Delete measurements after this many seconds"
            placeholder="Never"
            inputMode="numeric"
          />
        </>
      );
    case 'view':
      return (
        <>
          <Input
            {...fieldProps('source')}
            label="Collection or view it reads"
            className="font-mono!"
          />
          <Input
            {...fieldProps('pipeline')}
            multiline
            rows={6}
            label="Pipeline"
            placeholder='[{ $match: { status: "open" } }]'
            className="font-mono!"
          />
        </>
      );
    default:
      return form.kind satisfies never;
  }
}
