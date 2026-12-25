import { File, Plus, Trash2 } from 'lucide-react';
import type { HttpPart } from '@ext/http/shared/collection.types';
import { Button, Checkbox, Input } from '@host/renderer/ui';
import { FilePickField } from './FilePickField';
import { variablesTitle, type VariableHint } from './variableMarks';

type EditablePart = Exclude<HttpPart, { kind: 'unsupported' }>;

export interface MultipartFieldsProps {
  requestId: string;
  parts: readonly HttpPart[];
  onChange: (parts: HttpPart[]) => void;
  hintOf: VariableHint;
  problems: ReadonlyMap<string | undefined, string>;
}

export function MultipartFields({
  requestId,
  parts,
  onChange,
  hintOf,
  problems
}: MultipartFieldsProps) {
  const change = (
    part: EditablePart,
    patch: { name?: string; enabled?: false; contentType?: string }
  ) => onChange(parts.map(other => (other === part ? { ...part, ...patch } : other)));
  const add = (kind: EditablePart['kind']) => {
    const base = { id: crypto.randomUUID(), name: '' };
    onChange([
      ...parts,
      kind === 'text' ? { ...base, kind, value: '' } : { ...base, kind, path: '' }
    ]);
  };
  return (
    <div className="flex flex-col gap-1" role="group" aria-label="Parts">
      {parts.map((part, index) => {
        if (part.kind === 'unsupported') {
          return (
            <p key={part.id} className="text-text-muted text-xs">
              This version of Darang does not know this part. It is kept as it is.
            </p>
          );
        }
        const what = part.name.trim() || `Part ${index + 1}`;
        const problem = problems.get(part.id);
        return (
          <div key={part.id} className="flex flex-col gap-0.5">
            <div
              className={`grid grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1fr)_1.75rem] items-center gap-1 ${part.enabled === false ? 'opacity-60' : ''}`}
            >
              <Checkbox
                aria-label={`Send ${what}`}
                checked={part.enabled !== false}
                onChange={event =>
                  change(part, { enabled: event.target.checked ? undefined : false })
                }
              />
              <Input
                size="sm"
                className="font-mono"
                aria-label="Part name"
                placeholder="Name"
                value={part.name}
                onChange={event => change(part, { name: event.target.value })}
              />
              {part.kind === 'text' ? (
                <Input
                  size="sm"
                  className="font-mono"
                  aria-label={`Value of ${what}`}
                  placeholder="Value"
                  title={variablesTitle(part.value, hintOf)}
                  value={part.value}
                  onChange={event =>
                    onChange(
                      parts.map(other =>
                        other === part ? { ...part, value: event.target.value } : other
                      )
                    )
                  }
                />
              ) : (
                <FilePickField
                  requestId={requestId}
                  path={part.path}
                  onPick={path =>
                    onChange(parts.map(other => (other.id === part.id ? { ...part, path } : other)))
                  }
                />
              )}
              <Input
                size="sm"
                className="font-mono"
                aria-label={`Content type of ${what}`}
                placeholder="Content type"
                value={part.contentType ?? ''}
                onChange={event => change(part, { contentType: event.target.value || undefined })}
              />
              <Button
                variant="icon"
                size="sm"
                title="Remove"
                aria-label={`Remove ${what}`}
                onClick={() => onChange(parts.filter(({ id }) => id !== part.id))}
              >
                <Trash2 size={13} />
              </Button>
            </div>
            {problem && <p className="text-error pl-7 text-xs">{problem}</p>}
          </div>
        );
      })}
      <div className="flex gap-1">
        <Button variant="ghost" size="sm" icon={<Plus size={13} />} onClick={() => add('text')}>
          Add text
        </Button>
        <Button variant="ghost" size="sm" icon={<File size={13} />} onClick={() => add('file')}>
          Add file
        </Button>
      </div>
    </div>
  );
}
