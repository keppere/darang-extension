import { Plus } from 'lucide-react';
import type { HttpCapture, HttpVariable, KnownCapture } from '@ext/http/shared/collection.types';
import { newCapture } from '@ext/http/shared/checks/checkEdits';
import { captureProblem, MAX_CAPTURES } from '@ext/http/shared/checks/prepareChecks';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import type { HttpCapturedValue } from '@ext/http/shared/send.types';
import { Button, Input, Select } from '@host/renderer/ui';
import { CapturedValues } from './CapturedValues';
import { EntryRow } from './EntryRow';

const SOURCES: { value: KnownCapture['kind']; label: string }[] = [
  { value: 'body', label: 'JSON body' },
  { value: 'header', label: 'Header' }
];

interface CaptureRowProps {
  capture: KnownCapture;
  problem: string | undefined;
  onChange: (capture: KnownCapture) => void;
  onRemove: () => void;
}

function CaptureRow({ capture, problem, onChange, onRemove }: CaptureRowProps) {
  const { id, enabled, variable, kind } = capture;
  return (
    <EntryRow
      what={variable.trim() || 'the captured value'}
      testId="http-capture"
      isEnabled={enabled !== false}
      onToggle={isEnabled => onChange({ ...capture, enabled: isEnabled ? undefined : false })}
      onRemove={onRemove}
      problem={problem}
    >
      <div className="min-w-28 flex-1">
        <Input
          size="sm"
          className="font-mono"
          aria-label="Variable to save it in"
          aria-invalid={problem ? true : undefined}
          placeholder="Variable"
          spellCheck={false}
          autoComplete="off"
          value={variable}
          onChange={event => onChange({ ...capture, variable: event.target.value })}
        />
      </div>
      <div className="w-28 shrink-0">
        <Select
          size="sm"
          aria-label="Where it is in the reply"
          value={kind}
          options={SOURCES}
          onChange={({ target }) => {
            if (target.value === kind) return;
            onChange(
              target.value === 'header'
                ? { id, enabled, variable, kind: 'header', name: '' }
                : { id, enabled, variable, kind: 'body', path: '$.' }
            );
          }}
        />
      </div>
      <div className="min-w-32 flex-1">
        <Input
          size="sm"
          className="font-mono"
          aria-label={kind === 'header' ? 'Name of the header' : 'Path in the body'}
          placeholder={kind === 'header' ? 'Name' : '$.access_token'}
          spellCheck={false}
          autoComplete="off"
          value={kind === 'header' ? capture.name : capture.path}
          onChange={({ target }) =>
            onChange(
              capture.kind === 'header'
                ? { ...capture, name: target.value }
                : { ...capture, path: target.value }
            )
          }
        />
      </div>
    </EntryRow>
  );
}

export interface CaptureSectionProps {
  captures: readonly HttpCapture[];
  onChange: (captures: HttpCapture[]) => void;
  environment: HttpEnvironmentSummary | undefined;
  collectionVariables: readonly HttpVariable[];
  /** Of the request itself. */
  values?: readonly HttpVariable[];
  captured: readonly HttpCapturedValue[];
}

/** Values of the reply that later requests use, and the ones that are kept now. */
export function CaptureSection({
  captures,
  onChange,
  environment,
  collectionVariables,
  values,
  captured
}: CaptureSectionProps) {
  const remove = (id: string) => onChange(captures.filter(capture => capture.id !== id));
  return (
    <div className="flex flex-col gap-2">
      <p className="text-text-muted m-0 text-xs">
        Saved from each reply, for later requests to use as {'{{variable}}'}. The values stay on
        this device until Darang closes, and are treated like secrets.
      </p>
      <ul aria-label="Values to capture" className="m-0 flex list-none flex-col gap-1 p-0">
        {captures.map(capture =>
          capture.kind === 'unsupported' ? (
            <EntryRow
              key={capture.id}
              what="the unknown entry"
              testId="http-capture"
              isEnabled
              onRemove={() => remove(capture.id)}
            >
              <span className="text-text-secondary text-xs">
                This version of Darang does not know this entry. It is kept, and does nothing.
              </span>
            </EntryRow>
          ) : (
            <CaptureRow
              key={capture.id}
              capture={capture}
              problem={
                capture.enabled === false || capture.variable === ''
                  ? undefined
                  : captureProblem(capture.variable, { environment, collectionVariables, values })
              }
              onChange={next =>
                onChange(captures.map(other => (other.id === next.id ? next : other)))
              }
              onRemove={() => remove(capture.id)}
            />
          )
        )}
      </ul>
      <div>
        <Button
          variant="ghost"
          size="sm"
          icon={<Plus size={13} />}
          disabled={captures.length >= MAX_CAPTURES}
          onClick={() => onChange([...captures, newCapture(crypto.randomUUID())])}
        >
          Add value
        </Button>
      </div>
      {environment && <CapturedValues environment={environment} values={captured} />}
    </div>
  );
}
