// ──────────────────────────────────────────────
// The Schema tab: the fields found in some of a collection's documents, with what they were read from, and the validation
// rules of the collection.
// ──────────────────────────────────────────────

import { useMemo, useState } from 'react';
import { ListTree, RefreshCw, Square } from 'lucide-react';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { Button, LogoLoader, SegmentedControl } from '@host/renderer/ui';
import { cutText, sourceText } from '@ext/dialect-mongodb/shared/schemaRows';
import type { MongoSchemaAnalysis } from '@ext/dialect-mongodb/shared/schemaOps';
import { CentredMessage, ConnectButton, Notice } from '../documents/DocumentsNotices';
import { useValidationDraft } from '../validation/validationDrafts.store';
import { ValidationPart } from '../validation/ValidationPart';
import { isDraftChanged } from '../validation/validationState';
import { SchemaTree } from './SchemaTree';
import { useCollectionSchema, type CollectionSchema } from './useCollectionSchema';

type SchemaTabPart = 'fields' | 'validation';

export function MongoSchemaTab({ tabId, isActive, payload }: TabViewProps<'mongo-schema'>) {
  const schema = useCollectionSchema(payload, 'full');
  const draft = useValidationDraft(tabId);
  const hasUnsaved = useMemo(() => draft !== undefined && isDraftChanged(draft), [draft]);
  // The app takes down tabs that were not used for a while; one with unsaved rules comes back to them.
  const [part, setPart] = useState<SchemaTabPart>(hasUnsaved ? 'validation' : 'fields');
  const { analysis, isLoading, isConnected, stop, refresh } = schema;
  const { connectionId, database, collection } = payload;
  return (
    <div data-testid="mongo-schema-tab" className="bg-bg-app flex h-full min-h-0 flex-col">
      <div className="border-border-subtle flex items-center gap-2 border-b px-3 py-1.5">
        <ListTree size={14} className="text-accent shrink-0" aria-hidden="true" />
        <h2 className="text-text-primary m-0 min-w-0 truncate font-mono text-sm font-semibold">
          {database}.{collection}
        </h2>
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
        {analysis && part === 'fields' && (
          <span
            data-testid="mongo-schema-source"
            className="text-text-secondary min-w-0 truncate text-xs"
          >
            {sourceText(analysis)}
          </span>
        )}
        <div
          className={`ml-auto shrink-0 items-center gap-2 ${part === 'fields' ? 'flex' : 'hidden'}`}
        >
          {isLoading ? (
            <Button variant="secondary" size="sm" data-testid="mongo-schema-stop" onClick={stop}>
              <Square size={13} aria-hidden="true" />
              Stop
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              data-testid="mongo-schema-refresh"
              disabled={!isConnected}
              onClick={refresh}
            >
              <RefreshCw size={13} aria-hidden="true" />
              Refresh
            </Button>
          )}
        </div>
      </div>
      {part === 'validation' ? (
        <div className="min-h-0 flex-1">
          <ValidationPart tabId={tabId} target={payload} schema={schema} />
        </div>
      ) : (
        <>
          {analysis && <AnalysisNotices analysis={analysis} />}
          {analysis && !isConnected && (
            <Notice testId="mongo-schema-disconnected" tone="warning">
              Disconnected. This schema was read before.
              <ConnectButton connectionId={connectionId} />
            </Notice>
          )}
          <div className="min-h-0 flex-1" aria-busy={isLoading}>
            <SchemaBody schema={schema} connectionId={connectionId} isVisible={isActive} />
          </div>
        </>
      )}
    </div>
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

function SchemaBody({
  schema: { analysis, isConnected, ending, refresh },
  connectionId,
  isVisible
}: {
  readonly schema: CollectionSchema;
  readonly connectionId: string;
  readonly isVisible: boolean;
}) {
  if (analysis && analysis.schema.fields.length > 0) {
    return <SchemaTree analysis={analysis} isVisible={isVisible} />;
  }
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
