import { Button, SegmentedControl } from '@host/renderer/ui';
import type { FolderConflict, FolderSide } from '@ext/http/shared/folder/folder.types';
import { chooseSide } from './folder.store';

const WHAT: Record<FolderConflict['kind'], string> = {
  changed: 'changed on both sides',
  'deleted-in-darang': 'deleted in Darang, changed in the folder',
  'deleted-in-folder': 'changed in Darang, deleted in the folder'
};

const OPTIONS: Record<FolderConflict['kind'], { value: FolderSide; label: string }[]> = {
  changed: [
    { value: 'darang', label: "Darang's" },
    { value: 'folder', label: "The folder's" }
  ],
  'deleted-in-darang': [
    { value: 'darang', label: 'Delete' },
    { value: 'folder', label: 'Keep' }
  ],
  'deleted-in-folder': [
    { value: 'darang', label: 'Keep' },
    { value: 'folder', label: 'Delete' }
  ]
};

interface FolderConflictsProps {
  conflicts: readonly FolderConflict[];
  isLocked: boolean;
}

/** What both sides changed since the last time. Each needs an answer before anything is done. */
export function FolderConflicts({ conflicts, isLocked }: FolderConflictsProps) {
  if (conflicts.length === 0) return null;
  const keys = conflicts.map(({ key }) => key);
  return (
    <section
      aria-label="Conflicts"
      data-testid="http-folder-conflicts"
      className="border-warning-border bg-warning-muted rounded-md border p-2 text-sm"
    >
      <div className="flex items-center gap-2">
        <p className="text-text-primary m-0 flex-1 font-semibold">
          Choose what to keep. Changes that do not contradict each other are kept from both sides.
        </p>
        {conflicts.length > 1 && (
          <>
            <Button size="sm" disabled={isLocked} onClick={() => void chooseSide(keys, 'darang')}>
              All as in Darang
            </Button>
            <Button size="sm" disabled={isLocked} onClick={() => void chooseSide(keys, 'folder')}>
              All as in the folder
            </Button>
          </>
        )}
      </div>
      <ul className="m-0 mt-2 max-h-60 list-none overflow-y-auto p-0">
        {conflicts.map(({ key, label, kind, places, choice }) => (
          <li key={key} className="flex items-center gap-2 py-1">
            <div className="min-w-0 flex-1">
              <div className="text-text-primary truncate" title={label}>
                {label}
              </div>
              <div className="text-text-secondary truncate text-xs" title={places.join(', ')}>
                {WHAT[kind]}
                {places.length > 0 && `: ${places.join(', ')}`}
              </div>
            </div>
            <SegmentedControl<FolderSide | ''>
              size="sm"
              ariaLabel={`What to keep of ${label}`}
              value={choice ?? ''}
              options={OPTIONS[kind]}
              disabled={isLocked}
              onChange={side => {
                if (side !== '') void chooseSide([key], side);
              }}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
