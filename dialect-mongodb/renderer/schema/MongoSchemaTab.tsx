// ──────────────────────────────────────────────
// The Schema tab: the fields found in some of a collection's documents, with what they were read from, and the validation
// rules of the collection.
// ──────────────────────────────────────────────

import { useMemo, useState, type ReactNode } from 'react';
import { Square } from 'lucide-react';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { Button, LogoLoader, SegmentedControl } from '@host/renderer/ui';
import {
  cutText,
  schemaRows,
  sourceText,
  type SchemaRow
} from '@ext/dialect-mongodb/shared/schemaRows';
import type { MongoSchemaAnalysis } from '@ext/dialect-mongodb/shared/schemaOps';
import { countText } from '@ext/dialect-mongodb/shared/stagedEdits';
import { CentredMessage, ConnectButton, Notice } from '../documents/DocumentsNotices';
import { useOpenNodes } from '../documents/openNodes';
import { FilterBox, ScreenBar } from '../table/ScreenBar';
import { ScreenFooter } from '../table/ScreenFooter';
import { useOpenRow } from '../table/useOpenRow';
import { WithDrawer } from '../table/WithDrawer';
import { useValidationDraft } from '../validation/validationDrafts.store';
import { ValidationPart } from '../validation/ValidationPart';
import { isDraftChanged } from '../validation/validationState';
import { SchemaFieldDetails } from './SchemaFieldDetails';
import { SchemaTable } from './SchemaTable';
import { useCollectionSchema, type CollectionSchema } from './useCollectionSchema';

type SchemaTabPart = 'fields' | 'validation';

const NO_ROWS: readonly SchemaRow[] = [];
const rowId = ({ id }: SchemaRow) => id;

export function MongoSchemaTab({ tabId, isActive, payload }: TabViewProps<'mongo-schema'>) {
  const schema = useCollectionSchema(payload, 'full');
  const draft = useValidationDraft(tabId);
  const hasUnsaved = useMemo(() => draft !== undefined && isDraftChanged(draft), [draft]);
  // The app takes down tabs that were not used for a while; one with unsaved rules comes back to them.
  const [part, setPart] = useState<SchemaTabPart>(hasUnsaved ? 'validation' : 'fields');
  const partSwitch = (
    <SegmentedControl
      size="sm"
      className="shrink-0"
      ariaLabel="Part of the schema"
      value={part}
      options={[
        { value: 'fields', label: 'Fields' },
        { value: 'validation', label: hasUnsaved ? 'Validation (unsaved)' : 'Validation' }
      ]}
      onChange={setPart}
    />
  );
  return (
    <div data-testid="mongo-schema-tab" className="bg-bg-app flex h-full min-h-0 flex-col">
      {part === 'validation' ? (
        <ValidationPart
          tabId={tabId}
          isActive={isActive}
          target={payload}
          schema={schema}
          partSwitch={partSwitch}
        />
      ) : (
        <FieldsPart target={payload} schema={schema} partSwitch={partSwitch} />
      )}
    </div>
  );
}

function FieldsPart({
  target,
  schema,
  partSwitch
}: {
  readonly target: TabViewProps<'mongo-schema'>['payload'];
  readonly schema: CollectionSchema;
  readonly partSwitch: ReactNode;
}) {
  const { analysis, isLoading, isConnected, stop, refresh } = schema;
  const [filter, setFilter] = useState('');
  const { isOpenTo, toggle } = useOpenNodes();
  const all = useMemo(
    () => (analysis ? schemaRows(analysis.schema, analysis.examples, () => true) : NO_ROWS),
    [analysis]
  );
  const unfolded = useMemo(
    () => (analysis ? schemaRows(analysis.schema, analysis.examples, isOpenTo(0)) : NO_ROWS),
    [analysis, isOpenTo]
  );
  const { row, open, select, close } = useOpenRow(all, rowId);
  const fieldCount = all.filter(({ kind }) => kind === 'field').length;
  return (
    <>
      <ScreenBar>
        {partSwitch}
        <FilterBox
          label="Filter fields"
          value={filter}
          testId="mongo-schema-filter"
          onChange={setFilter}
        />
      </ScreenBar>
      {analysis && <AnalysisNotices analysis={analysis} />}
      {analysis && !isConnected && (
        <Notice testId="mongo-schema-disconnected" tone="warning">
          Disconnected. This schema was read before.
          <ConnectButton connectionId={target.connectionId} />
        </Notice>
      )}
      <WithDrawer
        drawer={row && { title: row.id, body: <SchemaFieldDetails target={target} row={row} /> }}
        onClose={close}
      >
        <div className="flex min-h-0 flex-1 flex-col" aria-busy={isLoading}>
          {all.length > 0 ? (
            <SchemaTable
              target={target}
              rows={filter.trim() === '' ? unfolded : all}
              filter={filter}
              onToggle={toggle}
              onOpen={open}
              onSelect={select}
            />
          ) : (
            <NoFields schema={schema} connectionId={target.connectionId} />
          )}
        </div>
        <ScreenFooter
          text={
            analysis && (
              <span data-testid="mongo-schema-source">
                {countText(fieldCount, 'field')} · {sourceText(analysis)}
              </span>
            )
          }
          isRunning={isLoading}
          refreshTestId="mongo-schema-refresh"
          canRefresh={isConnected}
          onRefresh={refresh}
        >
          {isLoading && (
            <Button variant="ghost" size="sm" data-testid="mongo-schema-stop" onClick={stop}>
              <Square size={12} aria-hidden="true" />
              Stop
            </Button>
          )}
        </ScreenFooter>
      </WithDrawer>
    </>
  );
}

function AnalysisNotices({ analysis }: { readonly analysis: MongoSchemaAnalysis }) {
  const cut = cutText(analysis);
  return (
    <>
      {cut && (
        <Notice testId="mongo-schema-cut" tone="warning">
          {cut}
        </Notice>
      )}
      {analysis.schema.isTruncated && (
        <Notice testId="mongo-schema-truncated" tone="warning">
          There are more fields than can be shown. The others are left out.
        </Notice>
      )}
      {analysis.hasValidator && (
        <Notice testId="mongo-schema-validator" tone="info">
          The fields that the collection&apos;s validator names are included.
        </Notice>
      )}
    </>
  );
}

function NoFields({
  schema: { analysis, isConnected, ending, refresh },
  connectionId
}: {
  readonly schema: CollectionSchema;
  readonly connectionId: string;
}) {
  if (analysis) {
    return (
      <CentredMessage
        testId="mongo-schema-empty"
        title={
          analysis.schema.documentCount === 0
            ? 'There are no documents to read a schema from'
            : 'The documents that were read have no fields'
        }
      />
    );
  }
  if (!isConnected) {
    return (
      <CentredMessage testId="mongo-schema-disconnected" title="Not connected">
        <ConnectButton connectionId={connectionId} />
      </CentredMessage>
    );
  }
  if (ending) {
    const hasFailed = ending.kind === 'failed';
    return (
      <CentredMessage
        testId={hasFailed ? 'mongo-schema-error' : 'mongo-schema-stopped'}
        title={hasFailed ? 'The schema could not be read' : 'Stopped'}
      >
        {hasFailed && (
          <p role="alert" className="text-error m-0 max-w-xl break-words">
            {ending.message}
          </p>
        )}
        <Button variant="secondary" size="sm" data-testid="mongo-schema-retry" onClick={refresh}>
          {hasFailed ? 'Retry' : 'Run again'}
        </Button>
      </CentredMessage>
    );
  }
  return (
    <div className="flex h-full items-center justify-center" data-testid="mongo-schema-loading">
      <LogoLoader size="md" />
    </div>
  );
}
