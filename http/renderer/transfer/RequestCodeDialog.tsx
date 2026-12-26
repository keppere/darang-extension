import { useMemo } from 'react';
import { Dialog, Select } from '@host/renderer/ui';
import { CODE_TARGETS, generateCode, type CodeTarget } from '@ext/http/shared/codegen';
import { exportNoteText } from '@ext/http/shared/transfer/importResult';
import { parseTemplate } from '@ext/http/shared/variables';
import { LazyTextBox } from '../request/LazyTextBox';
import { CopyButton } from '../response/CopyButton';
import { ownValuesNote } from './exportRequest';
import {
  chooseCodeTarget,
  closeRequestCode,
  useRequestCodeStore,
  type RequestCodeSession
} from './requestCode.store';

const hasReferences = (code: string): boolean =>
  parseTemplate(code).some(({ kind }) => kind === 'variable');

/** A request as a program in the language the user picks. */
export function RequestCodeDialog({ session }: { session: RequestCodeSession }) {
  const target = useRequestCodeStore(s => s.target);
  const result = useMemo(
    () => generateCode(target, session.request, session.scripts),
    [target, session]
  );
  const notes = result.ok
    ? [...new Set([...result.notes.map(exportNoteText), ...ownValuesNote(session.values)])]
    : [];
  return (
    <Dialog isOpen onClose={closeRequestCode} title={`“${session.name}” as code`} size="xl">
      <Dialog.Body>
        <div className="flex items-center gap-2">
          <Select
            size="sm"
            aria-label="Language"
            data-testid="http-code-language"
            value={target}
            options={CODE_TARGETS.map(({ id, label }) => ({ value: id, label }))}
            onChange={event => chooseCodeTarget(event.target.value as CodeTarget)}
          />
          <span className="flex-1" />
          {result.ok && <CopyButton label="Copy the code" read={() => result.code} />}
        </div>
        {result.ok ? (
          <div className="flex h-96" data-testid="http-request-code">
            <LazyTextBox
              key={target}
              label="The request as code"
              value={result.code}
              language={target}
              readOnly
            />
          </div>
        ) : (
          <div role="alert" className="text-error bg-error-muted rounded-md p-2 text-sm">
            {result.message}
          </div>
        )}
        {result.ok && hasReferences(result.code) && (
          <p className="text-text-secondary m-0 text-sm">
            Values of variables and secrets are not in it: write yours where the code says{' '}
            {'{{name}}'}.
          </p>
        )}
        {notes.length > 0 && (
          <ul className="text-text-secondary m-0 max-h-32 list-disc overflow-y-auto pl-5 text-sm">
            {notes.map(note => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        )}
      </Dialog.Body>
    </Dialog>
  );
}
