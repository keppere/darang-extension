import type { ReactNode } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Note, SectionHeading, type SectionProps } from '@host/renderer/connectionDialog';
import { Button, Checkbox, Input } from '@host/renderer/ui';
import type { EnvironmentDraft, SecretDraft } from './environmentDraft';

type Props = SectionProps<EnvironmentDraft>;

export function EnvironmentAddressSection({ draft, patch, errors }: Props) {
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="Address" />
      <Input
        label="Base URL"
        value={draft.baseUrl}
        onChange={e => patch({ baseUrl: e.target.value })}
        placeholder="https://api.example.com/v1"
        hint="Requests use it as {{baseUrl}}. An address on this computer keeps the environment on this device."
        error={errors.baseUrl}
        className="font-mono text-xs"
        spellCheck={false}
      />
      <Input
        label="Secrets may also go to"
        multiline
        rows={3}
        value={draft.allowedOrigins}
        onChange={e => patch({ allowedOrigins: e.target.value })}
        placeholder="https://auth.example.com"
        hint="One address per line. Darang asks before it sends a secret anywhere else."
        error={errors.allowedOrigins}
        className="font-mono text-xs"
        spellCheck={false}
      />
    </div>
  );
}

function AddButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button type="button" size="sm" onClick={onClick}>
      <Plus size={14} />
      {children}
    </Button>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button type="button" variant="ghost" size="sm" aria-label={label} onClick={onClick}>
      <Trash2 size={14} />
    </Button>
  );
}

const replaceById = <T extends { id: string }>(entries: T[], id: string, change: Partial<T>): T[] =>
  entries.map(entry => (entry.id === id ? { ...entry, ...change } : entry));

export function EnvironmentVariablesSection({ draft, patch, errors }: Props) {
  const { variables } = draft;
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading
        title="Variables"
        actions={
          <AddButton
            onClick={() =>
              patch({
                variables: [...variables, { id: crypto.randomUUID(), name: '', value: '' }]
              })
            }
          >
            Add variable
          </AddButton>
        }
      />
      {variables.length === 0 && (
        <Note>
          Use a variable in any part of a request as {'{{name}}'}. Put passwords and tokens under
          Secrets.
        </Note>
      )}
      {variables.map((variable, index) => {
        const label = variable.name.trim() || `variable ${index + 1}`;
        const change = (next: Partial<typeof variable>) =>
          patch({ variables: replaceById(variables, variable.id, next) });
        return (
          <div key={variable.id} className="flex items-start gap-2">
            <Checkbox
              aria-label={`Use ${label}`}
              className="mt-1.5"
              checked={variable.enabled !== false}
              onChange={e => change({ enabled: e.target.checked ? undefined : false })}
            />
            <div className="min-w-0 flex-1">
              <Input
                aria-label={`Name of ${label}`}
                value={variable.name}
                onChange={e => change({ name: e.target.value })}
                placeholder="name"
                error={errors[variable.id]}
                className="font-mono text-xs"
                spellCheck={false}
              />
            </div>
            <div className="min-w-0 flex-2">
              <Input
                aria-label={`Value of ${label}`}
                value={variable.value}
                onChange={e => change({ value: e.target.value })}
                placeholder="value"
                className="font-mono text-xs"
                spellCheck={false}
              />
            </div>
            <RemoveButton
              label={`Remove ${label}`}
              onClick={() => patch({ variables: variables.filter(({ id }) => id !== variable.id) })}
            />
          </div>
        );
      })}
    </div>
  );
}

export function EnvironmentSecretsSection({ draft, patch, errors }: Props) {
  const { secrets, removedSecretIds } = draft;
  const remove = ({ id, isSaved }: SecretDraft) =>
    patch({
      secrets: secrets.filter(secret => secret.id !== id),
      removedSecretIds: isSaved ? [...removedSecretIds, id] : removedSecretIds
    });
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading
        title="Secrets"
        actions={
          <AddButton
            onClick={() =>
              patch({
                secrets: [...secrets, { id: crypto.randomUUID(), name: '', isSaved: false }]
              })
            }
          >
            Add secret
          </AddButton>
        }
      />
      <Note>
        Secrets are encrypted with your master secret key. A saved value is never shown again: type
        a new one to replace it.
      </Note>
      {secrets.map((secret, index) => {
        const label = secret.name.trim() || `secret ${index + 1}`;
        const change = (next: Partial<SecretDraft>) =>
          patch({ secrets: replaceById(secrets, secret.id, next) });
        return (
          <div key={secret.id} className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <Input
                aria-label={`Name of ${label}`}
                value={secret.name}
                onChange={e => change({ name: e.target.value })}
                placeholder="name"
                error={errors[secret.id]}
                className="font-mono text-xs"
                spellCheck={false}
              />
            </div>
            <div className="min-w-0 flex-2">
              <Input
                aria-label={`Value of ${label}`}
                type="password"
                autoComplete="off"
                value={secret.value ?? ''}
                onChange={e => change({ value: e.target.value || undefined })}
                placeholder={secret.isSaved ? 'Saved. Type to replace it.' : 'value'}
                error={errors[`${secret.id}:value`]}
                className="font-mono text-xs"
              />
            </div>
            <RemoveButton label={`Remove ${label}`} onClick={() => remove(secret)} />
          </div>
        );
      })}
    </div>
  );
}
