import { useDeferredValue, useMemo, type RefObject } from 'react';
import { changeBodyKind, type BodyDrafts, type EditableBodyKind } from '@ext/http/shared/bodyKinds';
import type { HttpBody } from '@ext/http/shared/collection.types';
import { holdsTypedCredential } from '@ext/http/shared/historyTemplate';
import { Input, SegmentedControl } from '@host/renderer/ui';
import { FieldTable } from './FieldTable';
import { FilePickField } from './FilePickField';
import { LazyTextBox } from './LazyTextBox';
import { MultipartFields } from './MultipartFields';
import { markVariables, type VariableHint } from './variableMarks';

const KINDS: { value: EditableBodyKind; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'json', label: 'JSON' },
  { value: 'text', label: 'Text' },
  { value: 'form', label: 'Form' },
  { value: 'multipart', label: 'Multipart' },
  { value: 'file', label: 'File' }
];

export interface BodySectionProps {
  requestId: string;
  body: HttpBody | undefined;
  /** What was typed for the other kinds. */
  draftsRef: RefObject<BodyDrafts>;
  onChange: (body: HttpBody | undefined) => void;
  /** Of the whole body, or of a part. */
  onPickFile: (path: string, partId?: string) => void;
  hintOf: VariableHint;
  problems: ReadonlyMap<string | undefined, string>;
  onSend: () => void;
}

interface ContentTypeFieldProps {
  contentType: string | undefined;
  placeholder: string;
  onChange: (contentType: string | undefined) => void;
}

function ContentTypeField({ contentType, placeholder, onChange }: ContentTypeFieldProps) {
  return (
    <div className="w-64">
      <Input
        size="sm"
        className="font-mono"
        aria-label="Content type"
        placeholder={placeholder}
        value={contentType ?? ''}
        onChange={event => onChange(event.target.value || undefined)}
      />
    </div>
  );
}

function BodyFields({
  requestId,
  body,
  onChange,
  onPickFile,
  hintOf,
  problems,
  onSend
}: BodySectionProps) {
  const findMarks = useMemo(() => (text: string) => markVariables(text, hintOf), [hintOf]);
  if (!body) return null;
  switch (body.kind) {
    case 'json':
    case 'text':
      return (
        <>
          {body.kind === 'text' && (
            <ContentTypeField
              contentType={body.contentType}
              placeholder="text/plain"
              onChange={contentType => onChange({ ...body, contentType })}
            />
          )}
          <LazyTextBox
            key={body.kind}
            label="Body"
            language={body.kind === 'json' ? 'json' : 'plaintext'}
            value={body.text}
            onChange={text => onChange({ ...body, text })}
            findMarks={findMarks}
            onSubmit={onSend}
            exposeAs="e2eHttpBody"
          />
        </>
      );
    case 'form':
      return (
        <FieldTable
          label="Field"
          fields={body.fields}
          onChange={fields => onChange({ ...body, fields })}
          hintOf={hintOf}
          problems={problems}
        />
      );
    case 'multipart':
      return (
        <MultipartFields
          requestId={requestId}
          parts={body.parts}
          onChange={parts => onChange({ ...body, parts })}
          onPickFile={onPickFile}
          hintOf={hintOf}
          problems={problems}
        />
      );
    case 'file':
      return (
        <div className="flex flex-col gap-2">
          <FilePickField requestId={requestId} path={body.path} onPick={onPickFile} />
          <ContentTypeField
            contentType={body.contentType}
            placeholder="application/octet-stream"
            onChange={contentType => onChange({ ...body, contentType })}
          />
        </div>
      );
    case 'unsupported':
      return (
        <p className="text-text-muted text-xs">
          This version of Darang does not know this kind of body. It is kept as it is until you
          choose another.
        </p>
      );
    default:
      return body satisfies never;
  }
}

export function BodySection(props: BodySectionProps) {
  const { body, draftsRef, onChange, problems } = props;
  const kind = body?.kind ?? 'none';
  const general = problems.get(undefined);
  const shownBody = useDeferredValue(body);
  const holdsCredential = useMemo(() => holdsTypedCredential(shownBody), [shownBody]);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <SegmentedControl<EditableBodyKind | 'unsupported'>
        ariaLabel="Kind of body"
        size="sm"
        value={kind}
        options={
          kind === 'unsupported'
            ? [...KINDS, { value: kind, label: 'Unknown', disabled: true }]
            : KINDS
        }
        onChange={next => {
          if (next === 'unsupported') return;
          if (body) draftsRef.current = { ...draftsRef.current, [body.kind]: body };
          onChange(changeBodyKind(body, next, draftsRef.current));
        }}
      />
      {general && <p className="text-error text-xs">{general}</p>}
      <BodyFields {...props} />
      {holdsCredential && (
        <p role="status" className="text-warning-text shrink-0 text-xs">
          This body holds what looks like a credential, and it is saved in the collection as plain
          text. Keep it as a secret of the environment, and write {'{{its name}}'} here.
        </p>
      )}
    </div>
  );
}
