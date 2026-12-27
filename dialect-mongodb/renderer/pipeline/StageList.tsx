import { useMemo, useState, type Dispatch, type Ref } from 'react';
import type { PipelineAction, PipelineBuilder } from '@ext/dialect-mongodb/shared/pipelineBuilder';
import { queryPaths } from '@ext/dialect-mongodb/shared/schemaFields';
import type { MongoCollectionRef } from '../collectionTabs';
import { CentredMessage } from '../documents/DocumentsNotices';
import { useCollectionSchema } from '../schema/useCollectionSchema';
import type { PreviewedDocument } from './StagePreviewPanel';
import { StageRow } from './StageRow';

/** After these a document still has the collection's own fields. */
const KEEPS_FIELDS: ReadonlySet<string> = new Set([
  '$addFields',
  '$limit',
  '$match',
  '$sample',
  '$search',
  '$set',
  '$skip',
  '$sort',
  '$vectorSearch'
]);

/** A line for each stage, and under it what comes out of it. */
export function StageList({
  ref,
  target,
  builder: { stages, lock },
  isVisible,
  hasSearch,
  dispatch,
  onOpenDocument
}: {
  readonly ref: Ref<HTMLOListElement>;
  readonly target: MongoCollectionRef;
  readonly builder: PipelineBuilder;
  readonly isVisible: boolean;
  readonly hasSearch: boolean;
  readonly dispatch: Dispatch<PipelineAction>;
  readonly onOpenDocument: (document: PreviewedDocument) => void;
}) {
  const [previewed, setPreviewed] = useState<ReadonlySet<string>>(() => new Set());
  // The names of the fields are read when someone starts to write, not for every tab that opens.
  const [hasBeenUsed, setHasBeenUsed] = useState(false);
  const { analysis } = useCollectionSchema(target, 'small', hasBeenUsed);
  const paths = useMemo(() => (analysis ? queryPaths(analysis.schema) : []), [analysis]);
  const firstChange = stages.findIndex(
    ({ enabled, operator }) => enabled && !KEEPS_FIELDS.has(operator)
  );
  const togglePreview = (id: string) =>
    setPreviewed(previous => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  if (stages.length === 0) {
    return (
      <CentredMessage testId="mongo-pipeline-empty" title="No stages yet">
        <p className="m-0">Add a stage above, or write the pipeline as text.</p>
      </CentredMessage>
    );
  }
  return (
    <ol ref={ref} className="m-0 p-0" onFocus={() => setHasBeenUsed(true)}>
      {stages.map((stage, at) => (
        <StageRow
          key={stage.id}
          target={target}
          stages={stages}
          at={at}
          isLocked={lock !== undefined}
          paths={firstChange === -1 || at <= firstChange ? paths : undefined}
          showsPreview={previewed.has(stage.id)}
          isVisible={isVisible}
          hasSearch={hasSearch}
          dispatch={dispatch}
          onTogglePreview={togglePreview}
          onOpenDocument={onOpenDocument}
        />
      ))}
    </ol>
  );
}
