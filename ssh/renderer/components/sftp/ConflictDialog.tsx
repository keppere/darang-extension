import { useState } from 'react';
import type { SftpConflict, SftpConflictDecision } from '@ext/ssh/shared/types';
import { Button, Checkbox, Dialog } from '@host/renderer/ui';
import { longBytes } from '@ext/ssh/renderer/monitorFormat';

interface Props {
  conflict: SftpConflict;
  onAnswer: (decision: SftpConflictDecision, applyToAll: boolean) => void;
}

const stamp = (ms: number) => (ms ? new Date(ms).toLocaleString() : 'unknown');

/** A transfer's target already exists: what to do about it (and, optionally, the rest). */
export function ConflictDialog({ conflict, onAnswer }: Props) {
  const [all, setAll] = useState(false);
  const where = conflict.direction === 'download' ? 'on this computer' : 'on the server';
  const answer = (d: SftpConflictDecision) => onAnswer(d, all);
  const newer = conflict.incoming.mtime > conflict.existing.mtime;
  return (
    <Dialog
      isOpen
      onClose={() => answer('skip')}
      title="File already exists"
      size="md"
      closeOnOverlayClick={false}
    >
      <Dialog.Body>
        <p className="text-text-secondary m-0 text-sm">
          <strong className="text-text-primary font-mono">{conflict.name}</strong> is already there{' '}
          {where}.
        </p>
        <table className="text-xs">
          <tbody>
            <tr>
              <td className="text-text-muted pr-4">Existing</td>
              <td className="font-mono">{longBytes(conflict.existing.size)}</td>
              <td className="pl-4 font-mono">{stamp(conflict.existing.mtime)}</td>
            </tr>
            <tr>
              <td className="text-text-muted pr-4">Incoming</td>
              <td className="font-mono">{longBytes(conflict.incoming.size)}</td>
              <td className="pl-4 font-mono">
                {stamp(conflict.incoming.mtime)}
                {newer && <span className="text-success"> (newer)</span>}
              </td>
            </tr>
          </tbody>
        </table>
        <Checkbox
          label="Do this for the rest of this transfer"
          checked={all}
          onChange={e => setAll(e.target.checked)}
        />
      </Dialog.Body>
      <Dialog.Footer>
        <Button variant="ghost" onClick={() => answer('skip')}>
          Skip
        </Button>
        <Button variant="secondary" onClick={() => answer('rename')}>
          Keep both
        </Button>
        <Button variant="secondary" onClick={() => answer('overwrite-newer')}>
          Overwrite if newer
        </Button>
        <Button variant="danger" onClick={() => answer('overwrite')}>
          Overwrite
        </Button>
      </Dialog.Footer>
    </Dialog>
  );
}
