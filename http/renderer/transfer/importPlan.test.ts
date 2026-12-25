import { describe, expect, it, vi } from 'vitest';
import type { ImportPreview, StoredSecrets } from '@ext/http/shared/transfer/import.types';
import {
  formProblem,
  initialForm,
  NEW_ENVIRONMENT,
  NO_ENVIRONMENT,
  runImport,
  secretsToStore,
  type ImportSteps
} from './importPlan';
import { contentsText, secretsEffect } from './importTexts';

const preview = (parts: Partial<ImportPreview> = {}): ImportPreview => ({
  importId: 'i1',
  kind: 'collection',
  name: 'Shop',
  folderCount: 0,
  requestCount: 2,
  variableCount: 0,
  secrets: [{ name: 'apiToken', hasValue: true }],
  environments: [],
  notes: [],
  ...parts
});
const none = { reservedNames: [] };

describe('what is stored for an import', () => {
  const formOf = (p: ImportPreview, context = {}) => initialForm(p, context);

  it('suggests the environment in use, or else a new one named after the import', () => {
    expect(formOf(preview(), { environmentId: 'e1' }).secretsGoTo).toBe('e1');
    const form = formOf(preview());
    expect(form).toMatchObject({ secretsGoTo: NEW_ENVIRONMENT, environmentName: 'Shop' });
    expect(secretsToStore(preview(), form, none)).toMatchObject({
      target: { kind: 'new-environment', name: 'Shop', serverIndex: 0 },
      includesSecrets: true
    });
  });

  it('makes no environment for an import that needs none, or when the user says nowhere', () => {
    const plain = preview({ secrets: [] });
    expect(secretsToStore(plain, formOf(plain, { environmentId: 'e1' }), none)).toBeUndefined();
    const nowhere = { ...formOf(preview()), secretsGoTo: NO_ENVIRONMENT };
    expect(secretsToStore(preview(), nowhere, none)).toBeUndefined();
  });

  it('always makes a new environment of an environment, with its secrets or without', () => {
    const p = preview({ kind: 'environment' });
    const form = formOf(p, { environmentId: 'e1' });
    expect(secretsToStore(p, form, none)).toMatchObject({
      target: { kind: 'new-environment', name: 'Shop' },
      includesSecrets: true
    });
    const without = { ...form, secretsGoTo: NO_ENVIRONMENT };
    const typed = { ...without, typedValues: { pin: '1234' } };
    expect(secretsToStore(p, typed, none)).toMatchObject({
      includesSecrets: false,
      typedValues: {}
    });
  });

  it('starts from a server the file names', () => {
    const environments = [{ name: 'Live', baseUrl: 'https://a.example' }];
    const p = preview({ secrets: [], environments });
    expect(formOf(p)).toMatchObject({ secretsGoTo: NEW_ENVIRONMENT, environmentName: 'Live' });
  });

  it('asks for the names it needs', () => {
    const form = { ...formOf(preview()), name: ' ' };
    expect(formProblem(preview(), form, {})?.field).toBe('name');
    const request = preview({ kind: 'request' });
    const ref = { collectionId: 'c', requestId: 'r' };
    expect(formProblem(request, form, { ref })).toBeUndefined();
    const unnamed = { ...form, environmentName: '' };
    expect(formProblem(request, unnamed, { ref })?.field).toBe('environmentName');
  });
});

describe('runImport', () => {
  const stored: StoredSecrets = {
    environmentId: 'e1',
    secretCount: 1,
    names: [['apiToken', 'apiToken_2']]
  };
  const toStore = secretsToStore(preview(), initialForm(preview(), {}), none);

  function stepsWith(failing?: keyof ImportSteps) {
    const order: string[] = [];
    const step = <T>(name: keyof ImportSteps, result: T) =>
      vi.fn(async (..._args: unknown[]) => {
        order.push(name);
        if (name === failing) throw new Error('Disk full.');
        return result;
      });
    const steps = {
      store: step('store', stored),
      take: step('take', { kind: 'collection' as const, content: '{}' }),
      save: step('save', undefined)
    };
    return { order, steps };
  }

  it('stores the secrets, then saves what refers to them by the names they were given', async () => {
    const { order, steps } = stepsWith();
    expect(await runImport(preview(), toStore, steps)).toEqual({ ok: true, stored });
    expect(order).toEqual(['store', 'take', 'save']);
    expect(steps.take).toHaveBeenCalledWith('i1', stored.names);
    expect(steps.save).toHaveBeenCalledWith({ kind: 'collection', content: '{}' }, 'e1');
  });

  it('saves nothing when the secrets could not be stored', async () => {
    const { order, steps } = stepsWith('store');
    expect(await runImport(preview(), toStore, steps)).toEqual({
      ok: false,
      message: 'Nothing was saved. Disk full.'
    });
    expect(order).toEqual(['store']);
  });

  it.each(['take', 'save'] as const)(
    'says what is stored when it fails at "%s", and does not store it again',
    async failing => {
      const outcome = await runImport(preview(), toStore, stepsWith(failing).steps);
      expect(outcome).toEqual({
        ok: false,
        message: 'The collection was not saved. Disk full.',
        stored
      });
      const again = stepsWith();
      await runImport(preview(), toStore, again.steps, outcome.stored);
      expect(again.order).toEqual(['take', 'save']);
      expect(again.steps.take).toHaveBeenCalledWith('i1', stored.names);
    }
  );

  it('claims no stored secrets when there were none to store', async () => {
    const outcome = await runImport(preview(), undefined, stepsWith('save').steps);
    expect(outcome).toEqual({ ok: false, message: 'The collection was not saved. Disk full.' });
  });

  it('is done with an environment once that is stored', async () => {
    const { order, steps } = stepsWith();
    await runImport(preview({ kind: 'environment' }), toStore, steps);
    expect(order).toEqual(['store']);
  });
});

describe('the texts', () => {
  it('counts what comes in', () => {
    expect(contentsText(preview({ folderCount: 1, variableCount: 3 }))).toBe(
      'A collection with 1 folder, 2 requests and 3 variables. It is saved as a new collection.'
    );
    expect(contentsText(preview({ kind: 'environment', variableCount: 0 }))).toBe(
      'An environment with 1 secret.'
    );
  });

  it('says what becomes of the secrets', () => {
    const secrets = [
      { name: 'a', hasValue: true },
      { name: 'b', hasValue: false }
    ];
    const p = preview({ secrets });
    const form = initialForm(p, {});
    expect(secretsEffect(p, form)).toBe(
      'They are sealed there and never shown again. 1 has no value and is left out.'
    );
    expect(secretsEffect(p, { ...form, typedValues: { b: 'x' } })).not.toContain('left out');
    expect(secretsEffect(p, { ...form, secretsGoTo: NO_ENVIRONMENT })).toContain('not kept');
  });
});
