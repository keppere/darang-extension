import { Badge } from '@host/renderer/ui';
import { objectEntry } from '@ext/dialect-mongodb/shared/mongoValue';
import {
  stagedKind,
  type StagedDocument,
  type StagedKind
} from '@ext/dialect-mongodb/shared/stagedEdits';
import { previewText } from '@ext/dialect-mongodb/shared/valueText';

const MARK_VARIANTS = {
  edited: 'warning',
  new: 'success',
  deleted: 'error'
} as const satisfies Record<StagedKind, string>;

/** What a save will do with the document. */
export function MarkBadge({ staged }: { readonly staged: StagedDocument }) {
  const kind = stagedKind(staged);
  return (
    <Badge variant={MARK_VARIANTS[kind]} className="shrink-0" data-testid="mongo-staged-mark">
      {kind}
    </Badge>
  );
}

export function stagedName({ current }: StagedDocument): string {
  return previewText(objectEntry(current, '_id') ?? current, 60);
}
