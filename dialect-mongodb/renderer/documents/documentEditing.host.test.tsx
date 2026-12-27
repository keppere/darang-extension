// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.hoisted(() => {
  // The grid's stores read the bridge when they load; nothing here calls it.
  const handler: ProxyHandler<() => void> = {
    get: (_target, name) => (name === 'then' ? undefined : new Proxy(() => undefined, handler)),
    apply: () => Promise.resolve(null)
  };
  Object.assign(window, { electron: new Proxy(() => undefined, handler) });
});

const connection = vi.hoisted(() => ({ environment: 'development' }));
vi.mock('@host/renderer/query', () => ({
  useHostConnectionStatuses: () => ({ c1: 'connected' }),
  connectHostConnection: vi.fn(),
  getHostConnection: () => ({ id: 'c1', name: 'Shop', ...connection })
}));
vi.mock('@host/renderer/dialogs', () => ({
  hostDialogs: { confirm: vi.fn(), prompt: vi.fn(), alert: vi.fn() }
}));
vi.mock('../mongo.api', () => ({ callMongo: vi.fn() }));

import { hostDialogs } from '@host/renderer/dialogs';
import { getTabKind } from '@host/renderer/tabKinds';
import { activateForTest } from '@host/renderer/testing/activateForTest';
import type {
  MongoCollectionInfo,
  MongoFindPageResult,
  MongoWriteOutcome
} from '@ext/dialect-mongodb/shared/ops';
import { mongoRenderer } from '../index';
import { callMongo } from '../mongo.api';
import { forgetSettings } from './documentsMemory';
import { MongoDocumentsTab } from './MongoDocumentsTab';
import {
  countUnsavedDocuments,
  dispatchStaged,
  forgetStagedEdits,
  stagedEdits
} from './stagedEdits.store';

const payload = { connectionId: 'c1', database: 'shop', collection: 'orders' };
const INFO: MongoCollectionInfo = {
  kind: 'collection',
  isCapped: false,
  hasTransactions: true,
  optionsEjson: '{}'
};
const FIRST = '{"_id":{"$numberInt":"1"},"status":"open","total":{"$numberLong":"5"}}';
const SECOND = '{"_id":{"$numberInt":"2"},"status":"paid","total":{"$numberLong":"7"}}';
const FIRST_NOW = '{"_id":{"$numberInt":"1"},"status":"shipped","total":{"$numberLong":"5"}}';

type Op = Parameters<typeof callMongo>[1];
type Request = Record<string, unknown>;
let calls: { op: Op; req: Request }[];
let answers: Partial<Record<Op, (req: Request) => unknown>>;

function pageOf(...documentEjsons: string[]): MongoFindPageResult {
  return {
    documents: documentEjsons.map(documentEjson => ({
      kind: 'document',
      documentEjson,
      byteLength: documentEjson.length
    })),
    sortsInMemory: false
  };
}

const requestsOf = (op: Op) => calls.filter(call => call.op === op).map(call => call.req);
const outcomes =
  (...list: MongoWriteOutcome[]) =>
  () => ({ outcomes: list });

beforeEach(() => {
  vi.clearAllMocks();
  forgetSettings('t');
  forgetStagedEdits('t');
  connection.environment = 'development';
  vi.mocked(hostDialogs.confirm).mockResolvedValue(true);
  calls = [];
  answers = {
    'mongo.findPage': () => pageOf(FIRST, SECOND),
    'mongo.collectionInfo': () => INFO,
    'mongo.count': () => ({ count: 2, isEstimate: true })
  };
  vi.mocked(callMongo).mockImplementation(async (_connectionId, op, req) => {
    calls.push({ op, req: { ...req } });
    return (await answers[op]?.({ ...req })) as never;
  });
  // happy-dom lays nothing out, and a virtual list draws only what fits.
  for (const side of ['offsetHeight', 'offsetWidth', 'clientHeight', 'clientWidth'] as const) {
    vi.spyOn(HTMLElement.prototype, side, 'get').mockReturnValue(800);
  }
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function openTab() {
  const view = render(
    <StrictMode>
      <MongoDocumentsTab tabId="t" isActive payload={payload} />
    </StrictMode>
  );
  await screen.findByTestId('mongo-documents-table');
  await waitFor(() => expect(requestsOf('mongo.collectionInfo').length).toBeGreaterThan(0));
  await act(async () => undefined);
  return view;
}

const table = () => within(screen.getByTestId('mongo-documents-table'));
const valueField = () => screen.getByTestId<HTMLTextAreaElement>('mongo-field-value');
const click = (testId: string) => fireEvent.click(screen.getByTestId(testId));
const showPart = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));
const cellBox = () =>
  table().getByRole<HTMLTextAreaElement>('textbox', { name: /^(_id|status|total)$/ });
const statusBadges = () => screen.queryAllByTestId('mongo-staged-mark').map(el => el.textContent);

async function showView(name: string): Promise<void> {
  fireEvent.click(screen.getByTestId('mongo-documents-view'));
  fireEvent.click(await screen.findByRole('menuitem', { name }));
}

/** Opens the drawer of a row, as a double click on its number does. */
async function openRow(number: string): Promise<void> {
  fireEvent.doubleClick(table().getAllByText(number)[0]);
  await screen.findByTestId('mongo-drawer');
}

/** Changes a cell of the table where it stands. */
async function editCell(from: string, to: string): Promise<void> {
  fireEvent.doubleClick(table().getByText(from));
  fireEvent.change(cellBox(), { target: { value: to } });
  fireEvent.keyDown(cellBox(), { key: 'Enter' });
  await waitFor(() => expect(table().getByText(to)).toBeTruthy());
}

async function save(): Promise<void> {
  click('mongo-edit-save');
  await waitFor(() => expect(stagedEdits('t').isSaving).toBe(false));
}

async function deleteFirst(): Promise<void> {
  await showView('Tree');
  const tree = await screen.findByTestId('mongo-documents-tree');
  fireEvent.keyDown(tree, { key: 'Home' });
  fireEvent.keyDown(tree, { key: 'Delete' });
  await screen.findByTestId('mongo-edit-bar');
}

// ── Editing ──

describe('editing a value', () => {
  it('keeps the type, sends the change by path and shows what was saved', async () => {
    await openTab();
    await editCell('5', '6');
    expect(screen.getByTestId('mongo-edit-bar').textContent).toContain(
      '1 document not saved: 1 edited'
    );
    expect(requestsOf('mongo.applyEdits')).toHaveLength(0);
    const documentEjson = FIRST.replace('"5"', '"6"');
    answers['mongo.applyEdits'] = outcomes({ kind: 'done', documentEjson });
    await save();
    await waitFor(() => expect(screen.queryByTestId('mongo-edit-bar')).toBeNull());
    expect(requestsOf('mongo.applyEdits')).toEqual([
      {
        database: 'shop',
        collection: 'orders',
        allOrNothing: false,
        edits: [
          {
            loadedEjson: FIRST,
            change: {
              kind: 'fields',
              edits: [{ kind: 'set', path: ['total'], valueEjson: '{"$numberLong":"6"}' }]
            }
          }
        ]
      }
    ]);
    expect(table().getByText('6')).toBeTruthy();
  });

  it('opens with the old value selected, so that typing replaces it', async () => {
    await openTab();
    fireEvent.doubleClick(table().getByText('5'));
    await waitFor(() => expect(document.activeElement).toBe(cellBox()));
    expect([cellBox().selectionStart, cellBox().selectionEnd]).toEqual([0, 1]);
  });

  it('says what is wrong with a text, and does not take it', async () => {
    await openTab();
    fireEvent.doubleClick(table().getByText('5'));
    fireEvent.change(cellBox(), { target: { value: '5.5' } });
    fireEvent.keyDown(cellBox(), { key: 'Enter' });
    expect(table().getByRole('alert').textContent).toContain('whole number');
    expect(cellBox().value).toBe('5.5');
    expect(stagedEdits('t').documents).toHaveLength(0);
  });

  it('changes a value and its type in the dialog of the menu', async () => {
    await openTab();
    fireEvent.contextMenu(table().getByText('5'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit Value and Type…' }));
    await screen.findByTestId('mongo-field-dialog');
    fireEvent.change(valueField(), { target: { value: '5.5' } });
    expect(screen.getByTestId('mongo-field-problem').textContent).toContain('whole number');
    expect(screen.getByTestId<HTMLButtonElement>('mongo-field-apply').disabled).toBe(true);
    fireEvent.change(valueField(), { target: { value: '9' } });
    click('mongo-field-apply');
    await waitFor(() => expect(table().getByText('9')).toBeTruthy());
  });

  it('sets a value to null from the menu', async () => {
    await openTab();
    fireEvent.contextMenu(table().getByText('open'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Set to null' }));
    expect(stagedEdits('t').documents[0].steps[0].step).toMatchObject({
      kind: 'set',
      path: ['status'],
      value: { kind: 'null' }
    });
  });

  it('says why an _id cannot be edited, where it is tried', async () => {
    await openTab();
    // The first is the row's number.
    fireEvent.doubleClick(table().getAllByText('1')[1]);
    expect((await screen.findByTestId('mongo-edit-refused')).textContent).toContain('_id');
    expect(screen.queryByTestId('mongo-field-dialog')).toBeNull();
  });

  it('works in the tree with the keyboard, and Ctrl+Z takes the last change back', async () => {
    await openTab();
    await showView('Tree');
    const tree = await screen.findByTestId('mongo-documents-tree');
    const press = (key: string, init = {}) => fireEvent.keyDown(tree, { key, ...init });
    for (const key of ['Home', 'ArrowDown', 'ArrowDown', 'Enter']) press(key);
    const box = await screen.findByTestId<HTMLTextAreaElement>('mongo-value-input');
    expect(box.value).toBe('open');
    fireEvent.change(box, { target: { value: 'closed' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(tree.textContent).toContain('closed'));
    press('Delete');
    await waitFor(() => expect(tree.textContent).not.toContain('closed'));
    press('z', { ctrlKey: true });
    expect(tree.textContent).toContain('closed');
    press('z', { ctrlKey: true });
    expect(tree.textContent).toContain('open');
    expect(stagedEdits('t').documents).toHaveLength(0);
  });

  it('outlives another view, more documents and an unmounted tab', async () => {
    const next = { kind: 'after', idEjson: '{"$numberInt":"2"}' } as const;
    answers['mongo.findPage'] = req =>
      req.start ? pageOf('{"_id":"last"}') : { ...pageOf(FIRST, SECOND), next };
    const { unmount } = await openTab();
    await editCell('open', 'closed');
    await showView('JSON (Shell)');
    expect(screen.getByTestId('mongo-documents-json').textContent).toContain('"closed"');
    click('mongo-documents-load-more');
    await screen.findByText('3 documents');
    expect(screen.getByTestId('mongo-edit-bar')).toBeTruthy();
    unmount();
    showNothing();
    render(<MongoDocumentsTab tabId="t" isActive payload={payload} />);
    await screen.findByTestId('mongo-documents-json');
    expect(screen.getByTestId('mongo-documents-json').textContent).toContain('"closed"');
  });
});

function showNothing(): void {
  expect(screen.queryByTestId('mongo-documents-tab')).toBeNull();
}

describe('whole documents', () => {
  it('edits one as text, pointing at a mistake', async () => {
    await openTab();
    await showView('JSON (Shell)');
    fireEvent.click(screen.getAllByTestId('mongo-document-edit')[0]);
    const text = await screen.findByTestId('mongo-document-text');
    fireEvent.change(text, { target: { value: '{ _id: 1, status: }' } });
    expect((await screen.findByTestId('mongo-document-problem')).textContent).toContain('Line 1');
    fireEvent.change(text, { target: { value: '{ _id: 1, status: "new", total: Long("5") }' } });
    fireEvent.keyDown(text, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(stagedEdits('t').documents).toHaveLength(1));
    expect(new Set(statusBadges())).toEqual(new Set(['edited']));
    answers['mongo.applyEdits'] = outcomes({ kind: 'done', documentEjson: FIRST });
    await save();
    const [{ edits }] = requestsOf('mongo.applyEdits') as [{ edits: { change: unknown }[] }];
    expect(edits[0].change).toMatchObject({ kind: 'replace' });
  });

  it('asks before typed text is lost, and only then', async () => {
    await openTab();
    click('mongo-document-add');
    const text = await screen.findByTestId<HTMLTextAreaElement>('mongo-document-text');
    fireEvent.change(text, { target: { value: '{ status: "typed" }' } });

    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('radio', { name: 'Fields' }));
    await waitFor(() => expect(hostDialogs.confirm).toHaveBeenCalledTimes(1));
    await act(async () => undefined);
    expect(screen.getByTestId<HTMLTextAreaElement>('mongo-document-text').value).toBe(
      '{ status: "typed" }'
    );
    fireEvent.keyDown(text, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('mongo-document-text')).toBeNull());
    expect(hostDialogs.confirm).toHaveBeenCalledTimes(2);

    click('mongo-document-add');
    fireEvent.keyDown(await screen.findByTestId('mongo-document-text'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('mongo-document-text')).toBeNull());
    expect(hostDialogs.confirm).toHaveBeenCalledTimes(2);
  });

  it('adds one, and duplicates one under a new _id', async () => {
    await openTab();
    click('mongo-document-add');
    const text = await screen.findByTestId<HTMLTextAreaElement>('mongo-document-text');
    expect(text.value).toMatch(/_id: ObjectId\("[0-9a-f]{24}"\)/);
    fireEvent.change(text, { target: { value: '{ status: "added" }' } });
    click('mongo-document-apply');
    await waitFor(() => expect(table().getByText('added')).toBeTruthy());
    await showView('JSON (Shell)');
    fireEvent.click(screen.getAllByTestId('mongo-document-duplicate')[1]);
    await waitFor(() => expect(stagedEdits('t').documents).toHaveLength(2));
    expect(new Set(statusBadges())).toEqual(new Set(['new']));
    answers['mongo.insertDocuments'] = outcomes({ kind: 'done' });
    await save();
    const sent = requestsOf('mongo.insertDocuments').map(
      req => JSON.parse((req.documentEjsons as string[])[0]) as Record<string, unknown>
    );
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ status: 'added', _id: { $oid: expect.any(String) } });
    expect(sent[1]).toMatchObject({ status: 'open', _id: { $oid: expect.any(String) } });
    // The page is read again to show them where they belong.
    await waitFor(() => expect(screen.queryByTestId('mongo-edit-bar')).toBeNull());
  });
});

describe('the drawer', () => {
  it('opens from the row number, edits a field where it stands and goes to the next document', async () => {
    await openTab();
    await openRow('1');
    const drawer = within(screen.getByTestId('mongo-drawer'));
    fireEvent.doubleClick(drawer.getByText('"open"'));
    const box = drawer.getByTestId('mongo-value-input');
    fireEvent.change(box, { target: { value: 'closed' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(table().getByText('closed')).toBeTruthy());
    fireEvent.click(drawer.getByRole('button', { name: 'Next document' }));
    await waitFor(() => expect(drawer.getByText('"paid"')).toBeTruthy());
  });

  it('shows a change made in the table in its text, but never over typed text', async () => {
    await openTab();
    await openRow('1');
    fireEvent.click(screen.getByRole('radio', { name: 'Text' }));
    const text = await screen.findByTestId<HTMLTextAreaElement>('mongo-document-text');
    await editCell('5', '6');
    expect(text.value).toContain('Long("6")');
    fireEvent.change(text, { target: { value: '{ typed' } });
    await editCell('open', 'closed');
    expect(text.value).toBe('{ typed');
  });

  const typeInText = async (value: string) => {
    fireEvent.change(await screen.findByTestId('mongo-document-text'), { target: { value } });
  };
  const shownDocumentText = () =>
    screen.getByTestId<HTMLTextAreaElement>('mongo-document-text').value;

  it.each([
    ['another document is added', () => click('mongo-document-add')],
    ['the changes are saved', () => click('mongo-edit-save')],
    ['it closes', () => fireEvent.click(screen.getByRole('button', { name: /^Close drawer/ }))]
  ])('asks about typed text before %s', async (_when, act) => {
    await openTab();
    await editCell('5', '6');
    await openRow('1');
    fireEvent.click(screen.getByRole('radio', { name: 'Text' }));
    await typeInText('{ typed');
    vi.mocked(hostDialogs.confirm).mockResolvedValue(false);
    act();
    await waitFor(() => expect(hostDialogs.confirm).toHaveBeenCalledTimes(1));
    expect(hostDialogs.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Discard Your Text?' })
    );
    expect(shownDocumentText()).toBe('{ typed');
    expect(stagedEdits('t').documents).toHaveLength(1);
    expect(requestsOf('mongo.applyEdits')).toEqual([]);
  });

  it('asks once: the document that takes its place has no text of its own yet', async () => {
    await openTab();
    click('mongo-document-add');
    await typeInText('{ a: 1');
    click('mongo-document-add');
    await waitFor(() => expect(stagedEdits('t').documents).toHaveLength(2));
    expect(hostDialogs.confirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(shownDocumentText()).toContain('_id: ObjectId('));
    fireEvent.click(screen.getByRole('button', { name: /^Close drawer/ }));
    await waitFor(() => expect(screen.queryByTestId('mongo-document-text')).toBeNull());
    expect(hostDialogs.confirm).toHaveBeenCalledTimes(1);
  });

  it('keeps typed text while the app has the tab put away', async () => {
    const { unmount } = await openTab();
    await openRow('1');
    fireEvent.click(screen.getByRole('radio', { name: 'Text' }));
    await typeInText('{ typed');
    unmount();
    expect(countUnsavedDocuments('t')).toBe(1);
    await openTab();
    await openRow('1');
    await screen.findByTestId('mongo-document-text');
    expect(shownDocumentText()).toBe('{ typed');
    expect(hostDialogs.confirm).not.toHaveBeenCalled();
  });

  it('forgets the text of a new document that is discarded', async () => {
    await openTab();
    click('mongo-document-add');
    await typeInText('{ a: 1');
    act(() => dispatchStaged('t', { type: 'discardAll' }));
    expect(countUnsavedDocuments('t')).toBe(0);
  });
});

describe('the review', () => {
  it('lists each change with an undo, and shows the command that will run', async () => {
    await openTab();
    await editCell('5', '6');
    await editCell('open', 'closed');
    click('mongo-edit-review');
    await screen.findByTestId('mongo-review');
    const changes = screen.getAllByTestId('mongo-review-change');
    expect(changes.map(change => change.textContent)).toEqual([
      expect.stringContaining('total'),
      expect.stringContaining('"open" string → "closed" string')
    ]);
    showPart('Commands');
    const command = screen.getByTestId('mongo-review-commands').textContent;
    expect(command).toContain('updateOne(');
    expect(command).toContain('Long("6")');
    showPart('Changes');
    fireEvent.click(within(screen.getAllByTestId('mongo-review-change')[0]).getByText('Undo'));
    expect(screen.getAllByTestId('mongo-review-change')).toHaveLength(1);
  });
});

// ── Outcomes ──

describe('what a save says', () => {
  it.each([
    [{ kind: 'gone' }, 'no longer exists'],
    [{ kind: 'refused', reason: 'The shard key cannot change.' }, 'The shard key cannot change.'],
    [{ kind: 'failed', message: 'Document failed validation' }, 'Document failed validation'],
    [{ kind: 'notSaved' }, 'Not saved.'],
    [{ kind: 'needsConfirmation', reason: 'Too large.' }, 'Not deleted: Too large.']
  ] satisfies [MongoWriteOutcome, string][])('keeps a document after %o', async (outcome, says) => {
    vi.mocked(hostDialogs.confirm).mockResolvedValue(false);
    await openTab();
    await editCell('open', 'closed');
    answers['mongo.applyEdits'] = outcomes(outcome);
    await save();
    const row = await screen.findByTestId(`mongo-outcome-${outcome.kind}`);
    expect(row.textContent).toContain(says);
    expect(table().getByText('closed')).toBeTruthy();
    fireEvent.click(within(row).getByTestId('mongo-outcome-discard'));
    expect(table().getByText('open')).toBeTruthy();
  });

  it('takes a document that was saved away and keeps one that was not', async () => {
    await openTab();
    await editCell('5', '6');
    await editCell('7', '8');
    answers['mongo.applyEdits'] = req => {
      const [{ loadedEjson }] = req.edits as { loadedEjson: string }[];
      return loadedEjson === FIRST
        ? { outcomes: [{ kind: 'done', documentEjson: FIRST.replace('"5"', '"6"') }] }
        : { outcomes: [{ kind: 'failed', message: 'no' }] };
    };
    await save();
    expect(requestsOf('mongo.applyEdits')).toHaveLength(2);
    expect(screen.getByTestId('mongo-edit-bar').textContent).toContain('1 document not saved');
  });

  it('offers to compare or reload after a conflict, never to overwrite', async () => {
    await openTab();
    await editCell('open', 'closed');
    answers['mongo.applyEdits'] = outcomes({ kind: 'conflict', documentEjson: FIRST_NOW });
    await save();
    const row = await screen.findByTestId('mongo-outcome-conflict');
    expect(
      within(row)
        .getAllByRole('button')
        .map(button => button.textContent)
    ).toEqual(['Compare', 'Reload']);
    click('mongo-outcome-compare');
    const compare = await screen.findByTestId('mongo-compare');
    expect(compare.textContent).not.toMatch(/overwrite|anyway/i);
    const cells = within(screen.getByTestId('mongo-compare-field')).getAllByRole('cell');
    expect(cells.map(cell => cell.textContent)).toEqual([
      'status',
      '"open"',
      '"closed"',
      '"shipped"'
    ]);
    click('mongo-compare-reload');
    await waitFor(() => expect(table().getByText('shipped')).toBeTruthy());
    expect(stagedEdits('t').documents).toHaveLength(0);
    expect(requestsOf('mongo.applyEdits')).toHaveLength(1);
  });

  it.each([
    ['written', FIRST.replace('open', 'closed'), 'closed', 0],
    ['not written', FIRST, 'closed', 1]
  ])('finds out whether a write without an answer was %s', async (_what, now, shown, left) => {
    await openTab();
    await editCell('open', 'closed');
    answers['mongo.applyEdits'] = () => Promise.reject(new Error('connection closed'));
    await save();
    const row = await screen.findByTestId('mongo-outcome-unknown');
    expect(row.textContent).toContain('may already be saved');
    answers['mongo.readDocument'] = () => ({ documentEjson: now });
    fireEvent.click(within(row).getByTestId('mongo-outcome-reload'));
    await waitFor(() => expect(screen.queryByTestId('mongo-outcome-unknown')).toBeNull());
    expect(stagedEdits('t').documents).toHaveLength(left);
    expect(table().getByText(shown)).toBeTruthy();
  });
});

// ── Deleting ──

describe('deleting', () => {
  it('marks the document, asks when saving and deletes it as it was loaded', async () => {
    await openTab();
    await deleteFirst();
    expect(statusBadges()).toEqual(['deleted']);
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(false);
    await save();
    await waitFor(() => expect(hostDialogs.confirm).toHaveBeenCalledTimes(1));
    expect(requestsOf('mongo.deleteDocuments')).toHaveLength(0);
    answers['mongo.deleteDocuments'] = outcomes({ kind: 'done' });
    answers['mongo.findPage'] = () => pageOf(SECOND);
    await save();
    await waitFor(() => expect(screen.queryByTestId('mongo-edit-bar')).toBeNull());
    expect(requestsOf('mongo.deleteDocuments')[0].targets).toEqual([
      { kind: 'document', documentEjson: FIRST }
    ]);
  });

  it('deletes without comparing only after saying so', async () => {
    await openTab();
    await deleteFirst();
    answers['mongo.deleteDocuments'] = req => {
      const [{ kind }] = req.targets as { kind: string }[];
      return kind === 'document'
        ? { outcomes: [{ kind: 'needsConfirmation', reason: 'Too large to compare.' }] }
        : { outcomes: [{ kind: 'done' }] };
    };
    click('mongo-edit-save');
    await waitFor(() => expect(requestsOf('mongo.deleteDocuments')).toHaveLength(2));
    const asked = vi.mocked(hostDialogs.confirm).mock.calls[1][0];
    expect(asked).toMatchObject({ message: expect.stringContaining('not compared') });
    expect(requestsOf('mongo.deleteDocuments')[1].targets).toEqual([
      { kind: 'uncompared', keyEjson: '{"_id":{"$numberInt":"1"}}' }
    ]);
  });

  it('wants the name typed on a production connection', async () => {
    connection.environment = 'production';
    vi.mocked(hostDialogs.prompt).mockResolvedValue('Shop');
    answers['mongo.deleteDocuments'] = outcomes({ kind: 'done' });
    await openTab();
    await deleteFirst();
    click('mongo-edit-save');
    await waitFor(() => expect(requestsOf('mongo.deleteDocuments')).toHaveLength(1));
    expect(hostDialogs.prompt).toHaveBeenCalledTimes(1);
  });
});

describe('all or nothing', () => {
  it('sends every edit in one request', async () => {
    await openTab();
    await editCell('5', '6');
    await editCell('7', '8');
    fireEvent.click(screen.getByRole('checkbox', { name: 'All or nothing' }));
    answers['mongo.applyEdits'] = outcomes(
      { kind: 'conflict', documentEjson: FIRST_NOW },
      { kind: 'notSaved' }
    );
    await save();
    await screen.findByTestId('mongo-outcome-conflict');
    expect(screen.getByTestId('mongo-outcome-notSaved')).toBeTruthy();
    expect(requestsOf('mongo.applyEdits')).toHaveLength(1);
    expect(requestsOf('mongo.applyEdits')[0]).toMatchObject({ allOrNothing: true });
  });

  it('is not offered without transactions', async () => {
    answers['mongo.collectionInfo'] = () => ({ ...INFO, hasTransactions: false });
    await openTab();
    await editCell('5', '6');
    const box = screen.getByRole('checkbox', { name: 'All or nothing' });
    expect(box.closest('[title]')?.getAttribute('title')).toContain('no transactions');
  });
});

describe('closing the tab', () => {
  it('counts what is not saved, and forgets it once closed', async () => {
    activateForTest(mongoRenderer);
    const kind = getTabKind('mongo-documents');
    await openTab();
    expect(kind?.unsavedEdits?.count('t')).toBe(0);
    await editCell('5', '6');
    expect(kind?.unsavedEdits?.count('t')).toBe(1);
    expect(kind?.unsavedEdits?.describe(1)).toBe('1 document with changes that were never saved');
    act(() => kind?.onClosed?.(payload, 't'));
    expect(kind?.unsavedEdits?.count('t')).toBe(0);
  });

  it('stops a save that was still going', async () => {
    await openTab();
    await editCell('5', '6');
    await editCell('7', '8');
    let answer: (result: unknown) => void = () => undefined;
    answers['mongo.applyEdits'] = () => new Promise(resolve => (answer = resolve));
    click('mongo-edit-save');
    await waitFor(() => expect(requestsOf('mongo.applyEdits')).toHaveLength(1));
    act(() => forgetStagedEdits('t'));
    await act(async () => answer({ outcomes: [{ kind: 'done', documentEjson: FIRST }] }));
    expect(requestsOf('mongo.applyEdits')).toHaveLength(1);
    expect(stagedEdits('t').isSaving).toBe(false);
  });
});

// ── What cannot be edited ──

describe('what cannot be edited', () => {
  const VIEW_INFO: MongoCollectionInfo = {
    ...INFO,
    kind: 'view',
    editRefusal: 'A view is read-only.',
    insertRefusal: 'A view is read-only.'
  };

  it.each([
    ['a view', VIEW_INFO, 'A view is read-only.', true],
    [
      'a time series',
      { ...INFO, kind: 'timeseries', editRefusal: 'It is a time series collection.' },
      'time series',
      false
    ],
    [
      'a capped collection',
      { ...INFO, isCapped: true, editRefusal: 'It is capped.' },
      'capped',
      false
    ],
    [
      'a read-only connection',
      {
        ...INFO,
        editRefusal: 'This connection is read-only.',
        insertRefusal: 'This connection is read-only.'
      },
      'This connection is read-only.',
      true
    ]
  ] as const)('says why %s refuses', async (_what, info, reason, refusesNew) => {
    answers['mongo.collectionInfo'] = () => info;
    await openTab();
    expect((await screen.findByTestId('mongo-documents-edit-refusal')).textContent).toContain(
      reason
    );
    fireEvent.doubleClick(table().getByText('open'));
    expect(cellBox().readOnly).toBe(true);
    const add = screen.getByTestId<HTMLButtonElement>('mongo-document-add');
    expect(add.disabled).toBe(refusesNew);
    if (refusesNew) expect(add.title).toBe(reason);
  });

  it('says that documents loaded with a projection are not whole', async () => {
    await openTab();
    click('mongo-query-options');
    fireEvent.change(screen.getByLabelText('Projection'), { target: { value: '{ status: 1 }' } });
    click('mongo-query-run');
    await waitFor(() =>
      expect(requestsOf('mongo.findPage').at(-1)).toHaveProperty('projectionEjson')
    );
    await waitFor(() => expect(screen.getByTestId('mongo-query-run')).toBeTruthy());
    fireEvent.doubleClick(table().getByText('open'));
    expect(screen.getByTestId('mongo-edit-refused').textContent).toContain('projection');
    expect(cellBox().readOnly).toBe(true);
  });

  it('disables the menu and says why in it', async () => {
    answers['mongo.collectionInfo'] = () => VIEW_INFO;
    await openTab();
    await waitFor(() => expect(screen.getByText('view')).toBeTruthy());
    fireEvent.contextMenu(table().getByText('open'));
    const menu = within(await screen.findByRole('menu'));
    expect(menu.getByText('A view is read-only.')).toBeTruthy();
    const item = screen.getByText('Edit Value and Type…').closest('[role="menuitem"]');
    expect(item?.getAttribute('aria-disabled')).toBe('true');
  });
});
