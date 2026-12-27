// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.hoisted(() => {
  // The host's stores read the bridge when they load; nothing here calls it.
  const handler: ProxyHandler<() => void> = {
    get: (_target, name) => (name === 'then' ? undefined : new Proxy(() => undefined, handler)),
    apply: () => Promise.resolve(null)
  };
  Object.assign(window, { electron: new Proxy(() => undefined, handler) });
});

const connection = vi.hoisted(() => ({ status: 'connected' }));
const confirm = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock('@host/renderer/query', () => ({
  useHostConnectionStatuses: () => ({ c1: connection.status }),
  connectHostConnection: vi.fn(() => Promise.resolve({ status: 'connected' }))
}));
vi.mock('@host/renderer/dialogs', () => ({ hostDialogs: { confirm } }));
vi.mock('../mongo.api', () => ({ callMongo: vi.fn() }));

import { getTabKind } from '@host/renderer/tabKinds';
import { activateForTest } from '@host/renderer/testing/activateForTest';
import { readObjectText } from '@ext/dialect-mongodb/shared/mongoFilterText';
import { createSchemaAnalyser } from '@ext/dialect-mongodb/shared/schemaAnalyser';
import type { MongoSchemaAnalysis } from '@ext/dialect-mongodb/shared/schemaOps';
import {
  NO_RULES,
  type MongoSetValidatorResult,
  type MongoValidation,
  type MongoValidationRules,
  type MongoValidatorTest
} from '@ext/dialect-mongodb/shared/validationOps';
import { mongoRenderer } from '../index';
import { callMongo } from '../mongo.api';
import { MongoSchemaTab } from '../schema/MongoSchemaTab';
import { forgetSchemas } from '../schema/schemaCache';
import { forgetValidationDraft, hasUnsavedRules } from './validationDrafts.store';

const payload = { connectionId: 'c1', database: 'shop', collection: 'orders' };
const target = { database: 'shop', collection: 'orders' };

const STATUS: MongoValidationRules = {
  validatorEjson: '{"status":{"$in":["open"]}}',
  level: 'moderate',
  action: 'error'
};
const ALL_MEET: MongoValidatorTest = { checked: 4, failing: 0, first: [], total: 4 };
const ONE_BREAKS: MongoValidatorTest = {
  checked: 4,
  failing: 1,
  total: 4,
  first: [
    {
      idEjson: '{"$numberInt":"7"}',
      documentEjson: '{"_id":{"$numberInt":"7"},"status":"lost"}',
      failed: [{ path: 'status', rule: 'must be int' }]
    }
  ]
};

function analysisOf(texts: string[]): MongoSchemaAnalysis {
  const analyser = createSchemaAnalyser();
  for (const text of texts) {
    const result = readObjectText(text);
    if (result.ok && result.object) analyser.add([result.object]);
  }
  return {
    schema: analyser.schema(),
    examples: analyser.examples(),
    choices: analyser.choices(),
    budget: 'full',
    source: 'first',
    hasValidator: false
  };
}

const ORDERS = analysisOf(['{ status: "open" }', '{ status: "open", total: 1 }']);

/** What the server answers; a test changes one of them. */
const server: {
  validation: Omit<MongoValidation, 'hasErrorAndLog'> & { hasErrorAndLog?: boolean };
  check: () => Promise<MongoValidatorTest>;
  save: (rules: MongoValidationRules) => Promise<MongoSetValidatorResult>;
} = {
  validation: { rules: NO_RULES },
  check: () => Promise.resolve(ALL_MEET),
  save: rules => Promise.resolve({ kind: 'saved', rules })
};

const callsOf = (op: string) => vi.mocked(callMongo).mock.calls.filter(call => call[1] === op);
const editor = () => screen.getByTestId<HTMLTextAreaElement>('mongo-validation-text');
const click = (testId: string) => fireEvent.click(screen.getByTestId(testId));
const type = (value: string) =>
  fireEvent.change(editor(), { target: { value, selectionStart: value.length } });

beforeEach(() => {
  vi.clearAllMocks();
  connection.status = 'connected';
  forgetSchemas({ connectionId: 'c1' });
  forgetValidationDraft('t');
  server.validation = { rules: NO_RULES };
  server.check = () => Promise.resolve(ALL_MEET);
  server.save = rules => Promise.resolve({ kind: 'saved', rules });
  vi.mocked(callMongo).mockImplementation(((_id: string, op: string, req: unknown) => {
    switch (op) {
      case 'mongo.analyseSchema':
        return Promise.resolve(ORDERS);
      case 'mongo.readValidator':
        return Promise.resolve({ hasErrorAndLog: false, ...server.validation });
      case 'mongo.testValidator':
        return server.check();
      case 'mongo.setValidator':
        return server.save((req as { rules: MongoValidationRules }).rules);
      default:
        return Promise.reject(new Error(`Unexpected ${op}`));
    }
  }) as never);
});
afterEach(cleanup);

const tab = () => (
  <StrictMode>
    <MongoSchemaTab tabId="t" isActive payload={payload} />
  </StrictMode>
);

async function openPart() {
  const view = render(tab());
  fireEvent.click(screen.getByRole('radio', { name: 'Validation' }));
  await screen.findByTestId('mongo-validation');
  return view;
}

describe('the Validation part', () => {
  it('shows the rules, their level and what it means, and aborts the first of two mounts', async () => {
    server.validation = { rules: STATUS };
    await openPart();
    expect(editor().value).toBe('{ status: { $in: ["open"] } }');
    expect(screen.getByTestId('mongo-validation-level').textContent).toContain('Moderate');
    expect(screen.getByTestId('mongo-validation-settings').textContent).toContain('skipped');
    const signals = callsOf('mongo.readValidator').map(([, , , options]) => options?.signal);
    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(screen.queryByTestId('mongo-validation-bar')).toBeNull();
    expect(hasUnsavedRules('t')).toBe(false);
  });

  it('does not speak of checks where there are no rules', async () => {
    await openPart();
    const settings = () => screen.getByTestId('mongo-validation-settings').textContent;
    expect(settings()).toBe('Nothing is checked');
    type('{ status: "open" }');
    expect(settings()).toContain('Every new and changed document is checked');
  });

  it('says why a view has no rules, and why rules cannot be saved', async () => {
    server.validation = { rules: NO_RULES, unsupported: 'A view has no validation rules.' };
    render(tab());
    fireEvent.click(screen.getByRole('radio', { name: 'Validation' }));
    expect((await screen.findByTestId('mongo-validation-unsupported')).textContent).toContain(
      'A view has no validation rules.'
    );
    cleanup();

    server.validation = { rules: NO_RULES, saveRefusal: 'This connection is read-only.' };
    await openPart();
    type('{ a: 1 }');
    expect(screen.getByTestId('mongo-validation-readonly').textContent).toContain('read-only');
    expect(screen.getByTestId<HTMLButtonElement>('mongo-validation-save').disabled).toBe(true);
    expect(screen.getByTestId<HTMLButtonElement>('mongo-validation-check').disabled).toBe(false);
  });

  it('shows why the rules could not be read, and reads them again', async () => {
    vi.mocked(callMongo).mockRejectedValue(new Error('may not see the options'));
    render(tab());
    fireEvent.click(screen.getByRole('radio', { name: 'Validation' }));
    expect((await screen.findByTestId('mongo-validation-error')).textContent).toContain(
      'may not see the options'
    );
    vi.mocked(callMongo).mockResolvedValue({ rules: STATUS, hasErrorAndLog: false } as never);
    click('mongo-validation-retry');
    await screen.findByTestId('mongo-validation');
  });

  it('points at what is wrong with the text, and completes it', async () => {
    await openPart();
    type('{ $jsonSchema: { required: [');
    expect(screen.getByTestId('mongo-validation-problem').textContent).toContain('Line 1');
    expect(screen.getByTestId<HTMLButtonElement>('mongo-validation-save').disabled).toBe(true);
    await waitFor(() =>
      expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([
        'statusstring',
        'totalint32'
      ])
    );
    fireEvent.keyDown(editor(), { key: 'Tab' });
    expect(editor().value).toBe('{ $jsonSchema: { required: ["status"');
    type('{ $where: "1" }');
    expect(screen.getByTestId('mongo-validation-refusal').textContent).toContain('JavaScript');
  });
});

describe('checking', () => {
  it('lists the first documents that break the draft, with the rule and the document', async () => {
    server.check = () => Promise.resolve(ONE_BREAKS);
    await openPart();
    type('{ status: 1 }');
    click('mongo-validation-check');
    const failing = await screen.findByTestId('mongo-validation-failing');
    expect(within(failing).getByText('status')).toBeTruthy();
    expect(within(failing).getByText('must be int')).toBeTruthy();
    expect(callsOf('mongo.testValidator').at(-1)?.[2]).toEqual({
      ...target,
      validatorEjson: '{"status":{"$numberInt":"1"}}'
    });
    fireEvent.doubleClick(within(failing).getByText('7'));
    expect(screen.getByTestId('mongo-validation-document').textContent).toContain('status: "lost"');

    expect(screen.queryByTestId('mongo-validation-outdated')).toBeNull();
    type('{ status: 2 }');
    expect(screen.getByTestId('mongo-validation-outdated')).toBeTruthy();
  });

  it('says nothing of documents that meet the rules once there are none', async () => {
    await openPart();
    type('{ status: 1 }');
    click('mongo-validation-check');
    await screen.findByTestId('mongo-validation-summary');
    type('');
    expect(screen.queryByTestId('mongo-validation-result')).toBeNull();
  });

  it('can be stopped, and stops when the tab goes', async () => {
    server.check = () => new Promise(() => undefined);
    const view = await openPart();
    type('{ status: 1 }');
    click('mongo-validation-check');
    click('mongo-validation-check-stop');
    expect(screen.getByTestId('mongo-validation-stopped')).toBeTruthy();
    click('mongo-validation-check');
    view.unmount();
    const signals = callsOf('mongo.testValidator').map(([, , , options]) => options?.signal);
    expect(signals.every(signal => signal?.aborted)).toBe(true);
  });
});

describe('saving', () => {
  it('asks first and says how many documents break the rules and what happens to them', async () => {
    server.check = () => Promise.resolve(ONE_BREAKS);
    await openPart();
    type('{ status: 1 }');
    expect(hasUnsavedRules('t')).toBe(true);
    click('mongo-validation-save');
    const dialog = await screen.findByTestId('mongo-validation-save-dialog');
    expect((await within(dialog).findByTestId('mongo-validation-summary')).textContent).toContain(
      '1 of 4 documents breaks the rules.'
    );
    expect(within(dialog).getByTestId('mongo-validation-consequence').textContent).toContain(
      'is refused'
    );
    expect(callsOf('mongo.setValidator')).toEqual([]);

    click('mongo-validation-confirm');
    await waitFor(() => expect(screen.queryByTestId('mongo-validation-save-dialog')).toBeNull());
    expect(callsOf('mongo.setValidator')[0][2]).toEqual({
      ...target,
      loaded: NO_RULES,
      rules: { ...NO_RULES, validatorEjson: '{"status":{"$numberInt":"1"}}' }
    });
    expect(hasUnsavedRules('t')).toBe(false);
  });

  it('checks nothing when the rules go, and says that they go', async () => {
    server.validation = { rules: STATUS };
    await openPart();
    type('');
    click('mongo-validation-save');
    const dialog = await screen.findByTestId('mongo-validation-save-dialog');
    expect(dialog.textContent).toContain('will have no rules');
    click('mongo-validation-confirm');
    await screen.findByTestId('mongo-validation-none');
    expect(callsOf('mongo.testValidator')).toEqual([]);
    expect(callsOf('mongo.setValidator')[0][2]).toMatchObject({ loaded: STATUS, rules: NO_RULES });
  });

  it('shows both versions of a conflict, and keeps mine only when asked to', async () => {
    server.save = () => Promise.resolve({ kind: 'conflict', current: STATUS });
    await openPart();
    type('{ mine: 1 }');
    const save = async () => {
      click('mongo-validation-save');
      await screen.findByTestId('mongo-validation-summary');
      click('mongo-validation-confirm');
    };
    await save();
    expect((await screen.findByTestId('mongo-validation-theirs')).textContent).toContain('$in');
    expect(screen.getByTestId('mongo-validation-mine').textContent).toContain('mine');
    click('mongo-validation-keep-mine');
    expect(editor().value).toBe('{ mine: 1 }');
    expect(screen.queryByTestId('mongo-validation-moved')).toBeNull();

    server.save = rules => Promise.resolve({ kind: 'saved', rules });
    await save();
    await waitFor(() => expect(hasUnsavedRules('t')).toBe(false));
    expect(callsOf('mongo.setValidator')[1][2]).toMatchObject({ loaded: STATUS });
  });

  it('takes theirs and drops mine', async () => {
    server.save = () => Promise.resolve({ kind: 'conflict', current: STATUS });
    await openPart();
    type('{ mine: 1 }');
    click('mongo-validation-save');
    await screen.findByTestId('mongo-validation-summary');
    click('mongo-validation-confirm');
    await screen.findByTestId('mongo-validation-compare');
    click('mongo-validation-take-theirs');
    expect(editor().value).toBe('{ status: { $in: ["open"] } }');
    expect(hasUnsavedRules('t')).toBe(false);
  });

  it('stays open with the reason when it fails', async () => {
    server.save = () => Promise.reject(new Error('may not change validation rules'));
    await openPart();
    type('{ mine: 1 }');
    click('mongo-validation-save');
    await screen.findByTestId('mongo-validation-summary');
    click('mongo-validation-confirm');
    expect((await screen.findByTestId('mongo-validation-save-error')).textContent).toContain(
      'may not change'
    );
    expect(hasUnsavedRules('t')).toBe(true);
  });
});

describe('a draft from the schema', () => {
  it('replaces the text, with choices only when asked for', async () => {
    await openPart();
    const button = () => screen.getByTestId<HTMLButtonElement>('mongo-validation-draft');
    await waitFor(() => expect(button().disabled).toBe(false));
    fireEvent.click(button());
    click('mongo-validation-draft-start');
    expect(editor().value).toContain('required: ["status"]');
    expect(editor().value).not.toContain('enum');
    fireEvent.click(button());
    click('mongo-validation-enums');
    click('mongo-validation-draft-start');
    expect(editor().value).toContain('enum: ["open"]');
    expect(callsOf('mongo.setValidator')).toEqual([]);
  });
});

describe('unsaved rules', () => {
  it('come back with the tab, and are known to its close guard', async () => {
    activateForTest(mongoRenderer);
    const kind = getTabKind('mongo-schema');
    const view = await openPart();
    expect(kind?.unsavedEdits?.count('t')).toBe(0);
    type('{ mine: 1 }');
    expect(kind?.unsavedEdits?.count('t')).toBe(1);
    expect(kind?.unsavedEdits?.describe(1)).toBe('validation rules that were never saved');
    view.unmount();
    server.validation = { rules: STATUS };
    render(tab());
    expect((await screen.findByTestId('mongo-validation-moved')).textContent).toContain(
      'Someone else'
    );
    expect(editor().value).toBe('{ mine: 1 }');
    act(() => kind?.onClosed?.(payload, 't'));
    expect(kind?.unsavedEdits?.count('t')).toBe(0);
  });

  it('are dropped only after a question', async () => {
    server.validation = { rules: STATUS };
    await openPart();
    type('{ mine: 1 }');
    confirm.mockResolvedValueOnce(false);
    click('mongo-validation-discard');
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(editor().value).toBe('{ mine: 1 }');
    click('mongo-validation-discard');
    await waitFor(() => expect(editor().value).toBe('{ status: { $in: ["open"] } }'));
  });
});
