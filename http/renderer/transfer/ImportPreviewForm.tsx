import { holdsSomething } from '@ext/http/shared/requestContent';
import { useMemo } from 'react';
import { useScopedCloudDocuments } from '@host/renderer/cloudDocuments';
import { Button, Input, Select } from '@host/renderer/ui';
import { COLLECTION_TYPE } from '@ext/http/shared/collectionDocument';
import type { ImportPreview, StoredSecrets } from '@ext/http/shared/transfer/import.types';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';
import { findRequest } from '@ext/http/shared/collectionEdits';
import { useCollectionsStore } from '../collections/collections.store';
import { readDefaultCollection } from '../single/defaultCollection';
import { changeImportForm, chooseAnother } from './import.store';
import {
  needsEnvironment,
  NEW_ENVIRONMENT,
  NO_COLLECTION,
  NO_ENVIRONMENT,
  type FormProblem,
  type ImportContext,
  type ImportForm
} from './importPlan';
import { contentsText, secretsEffect } from './importTexts';

/** A form of hundreds of password fields helps nobody: the rest is filled in later, in the environment. */
const MAX_ASKED = 30;
const MAX_NAMED = 12;

interface PartProps {
  preview: ImportPreview;
  form: ImportForm;
  problem?: FormProblem;
  isLocked: boolean;
}

interface SecretsPartProps extends PartProps {
  /** They are in their environment already. */
  isStored: boolean;
}

/** Where the credentials go, and what to enter for those that came without a value. */
function SecretsPart({ preview, form, problem, isLocked, isStored }: SecretsPartProps) {
  const environments = useEnvironmentsStore(s => s.environments);
  const { secrets, kind, environments: servers } = preview;
  const isEnvironment = kind === 'environment';
  const withoutValue = secrets.filter(({ hasValue }) => !hasValue);
  const asked =
    isStored || form.secretsGoTo === NO_ENVIRONMENT ? [] : withoutValue.slice(0, MAX_ASKED);
  const notAsked = asked.length === 0 ? 0 : withoutValue.length - asked.length;
  const names = secrets.slice(0, MAX_NAMED).map(({ name }) => name);
  const more = secrets.length - names.length;
  const targetError = problem?.field === 'secretsGoTo' ? problem.message : undefined;
  const targets = isEnvironment
    ? [{ value: NEW_ENVIRONMENT, label: 'The new environment' }]
    : [
        { value: NEW_ENVIRONMENT, label: 'A new environment' },
        ...environments
          .filter(environment => !environment.problem)
          .map(({ id, name }) => ({ value: id, label: name })),
        ...(targetError ? [{ value: form.secretsGoTo, label: 'Not available' }] : [])
      ];
  return (
    <section className="border-border-subtle flex flex-col gap-3 rounded-md border p-3">
      {secrets.length > 0 && (
        <p className="text-text-secondary m-0 text-sm">
          {secrets.length === 1 ? 'Secret' : 'Secrets'}:{' '}
          <span className="text-text-primary font-mono text-xs break-all">{names.join(', ')}</span>
          {more > 0 && ` and ${more} more`}
        </p>
      )}
      <Select
        size="sm"
        label={secrets.length > 0 ? 'Keep the secrets in' : 'Environment'}
        data-testid="http-import-secrets"
        disabled={isLocked}
        error={targetError}
        value={form.secretsGoTo}
        options={[
          ...targets,
          {
            value: NO_ENVIRONMENT,
            label: secrets.length > 0 ? 'Nowhere: leave them out' : 'No environment'
          }
        ]}
        onChange={event => changeImportForm({ secretsGoTo: event.target.value })}
      />
      {!isEnvironment && form.secretsGoTo === NEW_ENVIRONMENT && (
        <Input
          size="sm"
          label="Name of the environment"
          disabled={isLocked}
          value={form.environmentName}
          error={problem?.field === 'environmentName' ? problem.message : undefined}
          onChange={event => changeImportForm({ environmentName: event.target.value })}
        />
      )}
      {form.secretsGoTo === NEW_ENVIRONMENT && servers.length > 1 && (
        <Select
          size="sm"
          label="Server"
          disabled={isLocked}
          value={String(form.serverIndex)}
          options={servers.map(({ name, baseUrl }, index) => ({
            value: String(index),
            label: `${name} (${baseUrl})`
          }))}
          onChange={event => {
            const serverIndex = Number(event.target.value);
            const environmentName = servers[serverIndex]?.name || preview.name;
            changeImportForm({ serverIndex, environmentName });
          }}
        />
      )}
      {secrets.length > 0 && !isStored && (
        <p className="text-text-muted m-0 text-xs" data-testid="http-import-secrets-effect">
          {secretsEffect(preview, form)}
        </p>
      )}
      {asked.map(({ name }) => (
        <Input
          key={name}
          size="sm"
          type="password"
          label={`Value of ${name}`}
          hint="It came without a value. Leave it empty to enter it later."
          autoComplete="off"
          disabled={isLocked}
          value={form.typedValues[name] ?? ''}
          onChange={event =>
            changeImportForm({
              typedValues: { ...form.typedValues, [name]: event.target.value }
            })
          }
        />
      ))}
      {notAsked > 0 && (
        <p className="text-text-muted m-0 text-xs">
          And {notAsked} more without a value. Enter those later, in the environment.
        </p>
      )}
    </section>
  );
}

/** What a request goes into: the one it was pasted in, a collection, or none. */
function RequestTarget({
  form,
  context: { ref },
  isLocked
}: Pick<PartProps, 'form' | 'isLocked'> & { context: ImportContext }) {
  const documents = useScopedCloudDocuments();
  const replaced = useCollectionsStore(s => {
    const entry = ref && s.open[ref.collectionId];
    return entry && findRequest(entry.collection, ref.requestId);
  });
  const collections = useMemo(
    () =>
      documents
        .filter(
          document =>
            document.type === COLLECTION_TYPE && readDefaultCollection(document) === undefined
        )
        .map(({ id, name }) => ({ value: id, label: name })),
    [documents]
  );
  if (ref) {
    return replaced && holdsSomething(replaced.request) ? (
      <p className="text-warning m-0 text-sm" role="note">
        This replaces what “{replaced.name}” holds now.
      </p>
    ) : null;
  }
  return (
    <Select
      size="sm"
      label="Save it in"
      data-testid="http-import-collection"
      disabled={isLocked}
      value={form.collectionId}
      options={[{ value: NO_COLLECTION, label: 'No collection' }, ...collections]}
      onChange={event => changeImportForm({ collectionId: event.target.value })}
    />
  );
}

interface ImportPreviewFormProps extends PartProps {
  context: ImportContext;
  stored?: StoredSecrets;
}

/** What an import holds, and where it is to go. */
export function ImportPreviewForm({
  preview,
  form,
  context,
  problem,
  stored,
  isLocked
}: ImportPreviewFormProps) {
  const storedIn = useEnvironmentsStore(
    s => stored && findEnvironment(s.environments, stored.environmentId)?.name
  );
  const newName = form.secretsGoTo === NEW_ENVIRONMENT ? form.environmentName : undefined;
  const storedName = storedIn ?? newName;
  const storedPlace = storedName === undefined ? 'you chose' : `“${storedName}”`;
  const hasSecrets = preview.secrets.length > 0;
  return (
    <>
      <p className="text-text-primary m-0 text-sm" data-testid="http-import-contents">
        {contentsText(preview)}
      </p>
      {stored && (
        <p className="text-text-secondary m-0 text-sm" role="note">
          {stored.secretCount === 0
            ? `The environment ${storedPlace} is saved already.`
            : `The secrets are already in the environment ${storedPlace}.`}{' '}
          Press Import to try only the rest again.
        </p>
      )}
      {!context.ref && (
        <Input
          size="sm"
          label="Name"
          disabled={isLocked}
          value={form.name}
          error={problem?.field === 'name' ? problem.message : undefined}
          onChange={event => changeImportForm({ name: event.target.value })}
        />
      )}
      {preview.kind === 'request' && (
        <RequestTarget form={form} context={context} isLocked={isLocked} />
      )}
      {(needsEnvironment(preview) || hasSecrets) && (
        <SecretsPart
          preview={preview}
          form={form}
          problem={problem}
          isLocked={isLocked || stored !== undefined}
          isStored={stored !== undefined}
        />
      )}
      {preview.notes.length > 0 && (
        <section>
          <h3 className="text-text-secondary m-0 mb-1 text-xs font-semibold">
            What changes on the way in
          </h3>
          <ul
            className="text-text-secondary m-0 max-h-48 list-disc overflow-y-auto pl-5 text-sm"
            data-testid="http-import-notes"
          >
            {preview.notes.map((note, index) => (
              // Notes never change while they are shown, and two can be the same.
              <li key={index}>{note}</li>
            ))}
          </ul>
        </section>
      )}
      {!stored && (
        <div>
          <Button variant="ghost" size="sm" disabled={isLocked} onClick={chooseAnother}>
            Import something else
          </Button>
        </div>
      )}
    </>
  );
}
