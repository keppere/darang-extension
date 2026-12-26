import { Button, Dialog } from '@host/renderer/ui';
import type { FolderConflict, FolderPlan } from '@ext/http/shared/folder/folder.types';
import {
  applyFolderPlan,
  applyProblem,
  closeFolderPlan,
  lookAgain,
  type FolderSession
} from './folder.store';
import { FolderConflicts } from './FolderConflicts';
import { FolderSecrets } from './FolderSecrets';

const CHANGE_WORDS = { added: 'New', changed: 'Changed', moved: 'Moved', removed: 'Removed' };

function Problems({ problems, problemCount }: FolderPlan & { kind: 'problems' }) {
  return (
    <div role="alert" className="border-error-border bg-error-muted rounded-md border p-2 text-sm">
      <p className="text-text-primary m-0 font-semibold">
        Nothing was read or changed, because the folder cannot be read as a whole:
      </p>
      <ul className="m-0 mt-1 max-h-60 list-disc overflow-y-auto pl-5 break-words">
        {problems.map(problem => (
          <li key={problem}>{problem}</li>
        ))}
        {problemCount > problems.length && <li>and {problemCount - problems.length} more</li>}
      </ul>
    </div>
  );
}

function Changes({
  changes,
  changeCount
}: Pick<FolderPlan & { kind: 'plan' }, 'changes' | 'changeCount'>) {
  return (
    <ul
      aria-label="Changes"
      data-testid="http-folder-changes"
      className="m-0 max-h-60 list-none overflow-y-auto p-0 text-sm"
    >
      {changes.map(({ change, label, file }, index) => (
        // Two requests of a folder can have the same name.
        <li key={index} className="flex min-w-0 gap-2 py-0.5">
          <span className="text-text-muted w-16 shrink-0">{CHANGE_WORDS[change]}</span>
          <span className="text-text-primary min-w-0 truncate" title={file ?? label}>
            {file ?? label}
          </span>
        </li>
      ))}
      {changeCount > changes.length && (
        <li className="text-text-muted">and {changeCount - changes.length} more</li>
      )}
    </ul>
  );
}

function nothingToDo(isWrite: boolean, conflicts: readonly FolderConflict[]): string | undefined {
  // What happens depends on answers that are not there yet.
  if (conflicts.some(({ choice }) => choice === undefined)) return undefined;
  if (conflicts.length > 0) return 'With this choice nothing changes here. It is remembered.';
  return isWrite
    ? 'The folder has everything that is in the collection. There is nothing to write.'
    : 'The collection has everything that is in the folder. There is nothing to read.';
}

function PlanView({
  session,
  plan
}: {
  session: FolderSession;
  plan: FolderPlan & { kind: 'plan' };
}) {
  const { direction, accepted, collection, busy } = session;
  const isWrite = direction === 'write';
  const { changeCount, pendingCount, leftAlone, leftAloneCount } = plan;
  const idleText = nothingToDo(isWrite, plan.conflicts);
  return (
    <>
      <FolderConflicts conflicts={plan.conflicts} isLocked={busy !== undefined} />
      {changeCount === 0 ? (
        idleText && <p className="text-text-secondary m-0 text-sm">{idleText}</p>
      ) : (
        <>
          <p className="text-text-secondary m-0 text-sm">
            {isWrite ? 'These files will change:' : 'This will change in Darang:'}
          </p>
          <Changes changes={plan.changes} changeCount={changeCount} />
        </>
      )}
      <FolderSecrets
        secrets={plan.secrets}
        accepted={accepted}
        isWrite={isWrite}
        collectionId={collection?.collectionId}
        isLocked={busy !== undefined}
      />
      {pendingCount > 0 && (
        <p className="text-text-secondary m-0 text-sm" data-testid="http-folder-pending">
          {isWrite
            ? `The folder has ${pendingCount === 1 ? 'a change' : `${pendingCount} changes`} that Darang does not have. ${pendingCount === 1 ? 'It stays' : 'They stay'} there until you read from the folder.`
            : `Darang has ${pendingCount === 1 ? 'a change' : `${pendingCount} changes`} that the folder does not have. ${pendingCount === 1 ? 'It stays' : 'They stay'} here until you write to the folder.`}
        </p>
      )}
      {plan.notes.map(note => (
        <p key={note} className="text-text-secondary m-0 text-sm">
          {note}
        </p>
      ))}
      {leftAloneCount > 0 && (
        <p className="text-text-muted m-0 text-xs">
          Not files of the collection, and left alone: {leftAlone.join(', ')}
          {leftAloneCount > leftAlone.length && ` and ${leftAloneCount - leftAlone.length} more`}
        </p>
      )}
    </>
  );
}

/** Shows what a write to a folder or a read from it does, and does it when the user says so. */
export function FolderDialog({ session }: { session: FolderSession }) {
  const { direction, path, plan, busy, error, collection } = session;
  const isWrite = direction === 'write';
  const name = collection?.name ?? (plan?.kind === 'plan' ? plan.name : undefined);
  const title = isWrite
    ? `Write “${name}” to its folder`
    : collection
      ? `Read “${name}” from its folder`
      : 'Open a collection from a folder';
  const problem = applyProblem(session);
  const isDone = plan?.kind === 'plan' && plan.changeCount === 0 && plan.conflicts.length === 0;
  return (
    <Dialog isOpen onClose={closeFolderPlan} title={title} size="lg" closeOnOverlayClick={false}>
      <Dialog.Body>
        <div className="flex flex-col gap-3" data-testid="http-folder">
          <p className="text-text-muted m-0 truncate font-mono text-xs" title={path}>
            {path}
          </p>
          {error && (
            <div role="alert" className="text-error bg-error-muted rounded-md p-2 text-sm">
              {error}
            </div>
          )}
          {!plan && busy === 'planning' && (
            <p className="text-text-muted m-0 text-sm">Comparing the collection with the folder…</p>
          )}
          {plan?.kind === 'problems' && <Problems {...plan} />}
          {plan?.kind === 'plan' && <PlanView session={session} plan={plan} />}
        </div>
      </Dialog.Body>
      <Dialog.Footer>
        <Button disabled={busy !== undefined} onClick={() => void lookAgain()}>
          Look Again
        </Button>
        <Button disabled={busy === 'applying'} onClick={closeFolderPlan}>
          {isDone ? 'Close' : 'Cancel'}
        </Button>
        {!isDone && (
          <Button
            variant="primary"
            loading={busy === 'applying'}
            disabled={busy !== undefined || problem !== undefined}
            title={problem}
            onClick={() => void applyFolderPlan()}
          >
            {isWrite ? 'Write to the Folder' : collection ? 'Read from the Folder' : 'Open'}
          </Button>
        )}
      </Dialog.Footer>
    </Dialog>
  );
}
