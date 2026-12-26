// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudDocument } from '@shared/types/document.types';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import type { ImportedContent, ImportPreview } from '@ext/http/shared/transfer/import.types';

const { http, createDocument, updateDocument, writeText, alert } = vi.hoisted(() => ({
  http: {
    readImport: vi.fn(),
    storeImportSecrets: vi.fn(),
    takeImport: vi.fn(),
    forgetImport: vi.fn(async () => undefined),
    checkExport: vi.fn(),
    saveExport: vi.fn(),
    copyCurlWithValues: vi.fn(),
    listEnvironments: vi.fn()
  },
  createDocument: vi.fn(),
  updateDocument: vi.fn(),
  writeText: vi.fn(),
  alert: vi.fn(async (_options: { title: string; message: string }) => undefined)
}));
vi.mock('../http.api', () => ({ httpApi: http }));
vi.mock('@host/renderer/dialogs', () => ({ hostDialogs: { alert } }));
vi.mock('@host/renderer/uiState', () => ({
  hostDialogs: { alert },
  writeHostClipboardText: writeText
}));
vi.mock('@renderer/bridge/api', () => ({
  api: { sync: { createDocument, updateDocument, loadTabs: () => Promise.resolve(null) } },
  invoke: (answer: unknown) => Promise.resolve(answer)
}));

vi.mock('@host/renderer/textEditor', () => ({
  TextBox: ({ label, value }: { label: string; value: string }) => (
    <pre aria-label={label}>{value}</pre>
  )
}));

import { resetDocuments, setStoredDocuments } from '@host/renderer/testing/documents';
import { getCloudSyncState } from '@host/renderer/cloudDocuments';
import { registerTabKind } from '@host/renderer/tabKinds';
import {
  emptyCollection,
  parseCollection,
  serializeCollection
} from '@ext/http/shared/collectionDocument';
import { addRequest, editRequest, findRequest } from '@ext/http/shared/collectionEdits';
import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import {
  getOpenCollection,
  showCollection,
  useCollectionsStore
} from '../collections/collections.store';
import { chooseEnvironment, getCollectionView } from '../collections/collectionViews.store';
import { useEnvironmentsStore } from '../environments.store';
import { closeExport, openExport, useExportStore } from './export.store';
import { copyAsCurl } from './exportRequest';
import {
  changeImportForm,
  closeImport,
  openImport,
  readPastedText,
  useImportStore
} from './import.store';
import { chooseCodeTarget, closeRequestCode, openRequestCode } from './requestCode.store';
import { TransferButton } from './TransferButton';
import { importCurlInto } from './importCurl';
import { TransferDialogs } from './TransferDialogs';

for (const id of ['http-collection', 'http-request'] as const) {
  registerTabKind({
    id,
    title: id,
    component: vi.fn() as never,
    icon: () => null,
    persisted: true
  });
}

const ID = 'doc-1';
const REF = { collectionId: ID, requestId: 'r1' };
const blank = addRequest(emptyCollection(), { id: 'r1', name: 'One' });

const documentOf = (id: string, content: string, name = 'API'): CloudDocument => ({
  id,
  userId: 'u',
  name,
  type: 'http-collection',
  content,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z'
});

function show(collection = blank): void {
  showCollection(ID, {
    name: 'API',
    collection,
    saved: collection,
    baseText: serializeCollection(collection),
    stored: { updatedAt: '', content: '' },
    replaced: []
  });
}
const shownRequest = () => findRequest(getOpenCollection(ID)!.collection, 'r1')!.request;

const preview = (parts: Partial<ImportPreview> = {}): ImportPreview => ({
  importId: 'i1',
  kind: 'collection',
  name: 'Shop',
  folderCount: 0,
  requestCount: 1,
  variableCount: 0,
  secrets: [{ name: 'apiToken', hasValue: true }],
  environments: [],
  notes: ['Moved 1 secret.'],
  ...parts
});
const request: HttpRequestTemplate = {
  method: 'POST',
  url: 'https://a.example',
  params: [],
  headers: []
};

const renderDialogs = () =>
  render(
    <StrictMode>
      <TransferDialogs />
    </StrictMode>
  );
const press = (name: string | RegExp) =>
  act(async () => void fireEvent.click(screen.getByRole('button', { name })));
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

async function openOn(read: ImportPreview, context = {}): Promise<void> {
  http.readImport.mockResolvedValue(read);
  renderDialogs();
  act(() => openImport(context));
  await screen.findByLabelText('Or paste it');
  type('Or paste it', 'the text');
  await press('Continue');
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  resetDocuments();
  useImportStore.setState({ session: undefined });
  useExportStore.setState({ session: undefined });
  useEnvironmentsStore.setState({ environments: [] });
  useCollectionsStore.setState({ open: {}, problems: {} });
  chooseEnvironment(ID, undefined);
  chooseEnvironment('doc-new', undefined);
  http.listEnvironments.mockResolvedValue([]);
  http.storeImportSecrets.mockResolvedValue({
    environmentId: 'e1',
    secretCount: 1,
    names: [['apiToken', 'apiToken_2']]
  });
  http.takeImport.mockResolvedValue({
    kind: 'collection',
    content: serializeCollection(blank)
  } satisfies ImportedContent);
  createDocument.mockImplementation(async (name: string, _type: string, content: string) =>
    documentOf('doc-new', content, name)
  );
});
afterEach(cleanup);
afterEach(closeRequestCode);

describe('the import dialog', () => {
  it('reads once, shows what comes in, and saves the secrets before the collection', async () => {
    await openOn(preview());
    expect(http.readImport).toHaveBeenCalledTimes(1);
    expect(http.readImport).toHaveBeenCalledWith('the text');
    expect(screen.getByTestId('http-import-contents').textContent).toContain('1 request');
    expect(screen.getByText('Moved 1 secret.')).toBeDefined();
    expect(createDocument).not.toHaveBeenCalled();

    type('Name of the environment', 'Shop dev');
    await press('Import');
    expect(http.storeImportSecrets).toHaveBeenCalledWith(
      expect.objectContaining({
        importId: 'i1',
        target: expect.objectContaining({ kind: 'new-environment', name: 'Shop dev' })
      })
    );
    expect(http.takeImport).toHaveBeenCalledWith('i1', [['apiToken', 'apiToken_2']]);
    expect(getCloudSyncState().documents.map(({ name }) => name)).toEqual(['Shop']);
    expect(getCollectionView('doc-new').environmentId).toBe('e1');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(http.forgetImport).toHaveBeenCalledWith('i1');
  });

  it('says where the secrets are when the collection was not saved, and tries only that again', async () => {
    createDocument.mockRejectedValueOnce(new Error('Disk full.'));
    await openOn(preview());
    await press('Import');
    expect(screen.getByRole('alert').textContent).toBe('The collection was not saved. Disk full.');
    expect(screen.getByText(/The secrets are already in the environment “Shop”/)).toBeDefined();
    await press('Import');
    expect(http.storeImportSecrets).toHaveBeenCalledTimes(1);
    expect(createDocument).toHaveBeenCalledTimes(2);
    expect(useImportStore.getState().session).toBeUndefined();
  });

  it('claims nothing when the secrets were not stored', async () => {
    http.storeImportSecrets.mockRejectedValueOnce(
      new Error('Unlock your master secret key first.')
    );
    await openOn(preview());
    await press('Import');
    expect(screen.getByRole('alert').textContent).toMatch(/^Nothing was saved\./);
    expect(screen.queryByText(/already in the environment/)).toBeNull();
    expect(http.takeImport).not.toHaveBeenCalled();
  });

  it('asks for a secret the file has no value for', async () => {
    await openOn(preview({ secrets: [{ name: 'pin', hasValue: false }] }));
    expect(screen.getByTestId('http-import-secrets-effect').textContent).toContain('left out');
    type('Value of pin', '1234');
    await press('Import');
    expect(http.storeImportSecrets.mock.calls[0][0]).toMatchObject({
      typedValues: { pin: '1234' }
    });
  });

  it('starts with the environment it was opened from, unless that cannot be changed', () => {
    const environment = { id: 'e1', name: 'Dev' } as HttpEnvironmentSummary;
    const startedWith = () => useImportStore.getState().session?.read?.form.secretsGoTo;
    useEnvironmentsStore.setState({ environments: [environment] });
    openImport({ environmentId: 'e1' }, preview());
    expect(startedWith()).toBe('e1');
    useEnvironmentsStore.setState({ environments: [{ ...environment, problem: 'locked' }] });
    openImport({ environmentId: 'e1' }, preview());
    expect(startedWith()).toBe('new');
  });

  it('shows why a text cannot be read, and keeps it', async () => {
    http.readImport.mockRejectedValue(new Error('The input is not valid JSON.'));
    renderDialogs();
    act(() => openImport());
    await screen.findByLabelText('Or paste it');
    type('Or paste it', '{');
    await press('Continue');
    expect(screen.getByRole('alert').textContent).toBe('The input is not valid JSON.');
    expect(screen.getByLabelText<HTMLTextAreaElement>('Or paste it').value).toBe('{');
  });

  it('lets go of an answer that comes after it was closed', async () => {
    let answer: (read: ImportPreview) => void = () => undefined;
    http.readImport.mockReturnValue(new Promise(resolve => (answer = resolve)));
    openImport();
    const reading = readPastedText('x');
    closeImport();
    openImport();
    answer(preview());
    await reading;
    expect(useImportStore.getState().session?.read).toBeUndefined();
    expect(http.forgetImport).toHaveBeenCalledWith('i1');
  });

  it('lets go of what it cannot show because it is busy', () => {
    http.readImport.mockReturnValue(new Promise(() => undefined));
    openImport();
    void readPastedText('x');
    openImport({}, preview({ importId: 'i2' }));
    expect(http.forgetImport).toHaveBeenCalledWith('i2');
    useImportStore.setState({ session: undefined });
  });

  it('gives the collection no environment when the user said so', async () => {
    useEnvironmentsStore.setState({ environments: [{ id: 'e1', name: 'Live' } as never] });
    await openOn(preview(), { environmentId: 'e1' });
    act(() => changeImportForm({ secretsGoTo: 'none' }));
    await press('Import');
    expect(getCollectionView('doc-new').environmentId).toBeUndefined();
  });

  it('gives the collection the environment it was opened from when there was nothing to ask', async () => {
    useEnvironmentsStore.setState({ environments: [{ id: 'e1', name: 'Live' } as never] });
    await openOn(preview({ secrets: [] }), { environmentId: 'e1' });
    await press('Import');
    expect(getCollectionView('doc-new').environmentId).toBe('e1');
  });

  it('forgets what was typed once it is stored, and names the environment that has it', async () => {
    createDocument.mockRejectedValueOnce(new Error('Disk full.'));
    useEnvironmentsStore.setState({ environments: [{ id: 'e1', name: 'Live' } as never] });
    await openOn(preview({ secrets: [{ name: 'pin', hasValue: false }] }), { environmentId: 'e1' });
    type('Value of pin', '1234');
    await press('Import');
    expect(JSON.stringify(useImportStore.getState())).not.toContain('1234');
    expect(screen.queryByText(/left out/)).toBeNull();
    expect(screen.getByText(/already in the environment “Live”/)).toBeDefined();
    act(() => useEnvironmentsStore.setState({ environments: [] }));
    expect(screen.getByText(/already in the environment you chose/)).toBeDefined();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Import' }).disabled).toBe(false);
  });

  it('does not import into an environment that is gone or locked', async () => {
    const environment = { id: 'e1', name: 'Live' } as HttpEnvironmentSummary;
    useEnvironmentsStore.setState({ environments: [environment] });
    await openOn(preview(), { environmentId: 'e1' });
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Import' });
    expect(button.disabled).toBe(false);
    for (const environments of [[], [{ ...environment, problem: 'locked' as const }]]) {
      act(() => useEnvironmentsStore.setState({ environments }));
      expect(button.disabled).toBe(true);
      expect(screen.getByText(/can no longer be used/)).toBeDefined();
    }
  });

  it('says what is missing also where the request has no name to enter', async () => {
    show();
    await openOn(preview({ kind: 'request', name: '' }), { ref: REF });
    expect(screen.getByText('Enter a name.')).toBeDefined();
  });

  it('says how many secrets it does not ask for', async () => {
    const secrets = Array.from({ length: 35 }, (_, i) => ({ name: `s${i}`, hasValue: false }));
    await openOn(preview({ secrets }));
    expect(screen.getAllByLabelText(/^Value of/)).toHaveLength(30);
    expect(screen.getByText(/5 more/)).toBeDefined();
  });

  it('reads a huge paste at once, also after something was typed', async () => {
    http.readImport.mockReturnValue(new Promise(() => undefined));
    renderDialogs();
    act(() => openImport());
    const field = await screen.findByLabelText<HTMLTextAreaElement>('Or paste it');
    type('Or paste it', '[]');
    field.setSelectionRange(1, 1);
    const pasted = 'x'.repeat(100_000);
    fireEvent.paste(field, { clipboardData: { getData: () => pasted } });
    expect(http.readImport).toHaveBeenCalledWith(`[${pasted}]`);
    expect(field.value).toBe('[]');
    useImportStore.setState({ session: undefined });
  });
});

it('says whether the menu of the button is open', () => {
  render(<TransferButton label="More" items={() => [{ label: 'One', onClick: vi.fn() }]} />);
  const button = screen.getByRole('button', { name: 'More' });
  expect(button.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(button);
  expect(button.getAttribute('aria-expanded')).toBe('true');
});

describe('importing one request', () => {
  const one = () => preview({ kind: 'request', name: 'POST /a', secrets: [], notes: [] });
  beforeEach(() => http.takeImport.mockResolvedValue({ kind: 'request', request }));

  it('adds it to a collection no tab shows', async () => {
    const content = serializeCollection(blank);
    setStoredDocuments([documentOf(ID, content)]);
    updateDocument.mockImplementation(async (id: string, _name: unknown, text: string) =>
      documentOf(id, text)
    );
    await openOn(one(), { collectionId: ID });
    await press('Import');
    const [id, , saved, , , base] = updateDocument.mock.calls[0];
    expect([id, base]).toEqual([ID, content]);
    const parsed = parseCollection(saved);
    if (!parsed.ok) throw new Error(parsed.reason);
    expect(parsed.collection.items).toMatchObject([{ name: 'One' }, { name: 'POST /a', request }]);
  });

  it('puts it with the single requests when no collection is chosen', async () => {
    setStoredDocuments([]);
    updateDocument.mockImplementation(async (id: string, _name: unknown, content: string) =>
      documentOf(id, content)
    );
    await openOn(one());
    await press('Import');
    const [single] = getCloudSyncState().documents;
    const parsed = parseCollection(single.content ?? '');
    expect(parsed.ok && parsed.collection).toMatchObject({
      isDefault: true,
      items: [{ name: 'POST /a', request }]
    });
  });

  it('keeps the names of the collection it goes to', async () => {
    show({ ...blank, variables: [{ id: 'v', name: 'apiToken', value: 'x' }] });
    await openOn({ ...one(), secrets: [{ name: 'apiToken', hasValue: true }] }, { ref: REF });
    await press('Import');
    expect(http.storeImportSecrets.mock.calls[0][0].reservedNames).toEqual(['apiToken']);
    expect(getCollectionView(ID).environmentId).toBe('e1');
  });
});

describe('importCurlInto', () => {
  const plain = () => preview({ kind: 'request', secrets: [], notes: [] });
  beforeEach(() => {
    http.takeImport.mockResolvedValue({ kind: 'request', request });
    http.readImport.mockResolvedValue(plain());
  });

  it('leaves what is no cURL command to the field', () => {
    for (const text of ['https://a.example', 'curlew', '{{baseUrl}}/curl']) {
      expect(importCurlInto(REF, text)).toBe(false);
    }
    expect(http.readImport).not.toHaveBeenCalled();
  });

  it('fills an empty request at once', async () => {
    show();
    expect(importCurlInto(REF, 'curl https://a.example')).toBe(true);
    await waitFor(() => expect(shownRequest()).toEqual(request));
    expect(useImportStore.getState().session).toBeUndefined();
    expect(http.forgetImport).toHaveBeenCalledWith('i1');
  });

  it('lets go of the command also when it could not be taken', async () => {
    show();
    http.takeImport.mockRejectedValue(new Error('Gone.'));
    importCurlInto(REF, 'curl https://a.example');
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(http.forgetImport).toHaveBeenCalledWith('i1');
  });

  it('asks before it replaces something', async () => {
    show(editRequest(blank, 'r1', r => ({ ...r, url: 'https://old.example' })));
    renderDialogs();
    act(() => void importCurlInto(REF, 'curl https://a.example'));
    expect(await screen.findByText(/This replaces what “One” holds now/)).toBeDefined();
    expect(shownRequest().url).toBe('https://old.example');
    await press('Import');
    expect(shownRequest()).toEqual(request);
  });

  it('asks where the secrets go', async () => {
    show();
    http.readImport.mockResolvedValue(preview({ kind: 'request' }));
    importCurlInto(REF, 'curl https://a.example');
    await waitFor(() => expect(useImportStore.getState().session?.read).toBeDefined());
    expect(shownRequest().url).toBe('');
  });

  it('says why a command cannot be read', async () => {
    show();
    http.readImport.mockRejectedValue(new Error('No URL was found in the cURL command.'));
    importCurlInto(REF, 'curl -v');
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(alert.mock.calls[0][0].message).toBe('No URL was found in the cURL command.');
  });
});

describe('export', () => {
  it('warns of a credential that would leave with the collection', async () => {
    http.checkExport.mockResolvedValue({
      notes: ['Skipped 1 unsupported item during export.'],
      literalSecrets: ['List'],
      literalSecretCount: 1
    });
    http.saveExport.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    show();
    renderDialogs();
    await act(() => openExport(ID));
    expect(await screen.findByText('List')).toBeDefined();
    expect(screen.getByText('Skipped 1 unsupported item during export.')).toBeDefined();
    await press('Export with them…');
    expect(http.saveExport).toHaveBeenCalledWith(serializeCollection(blank), 'API');
    expect(screen.getByRole('dialog')).toBeDefined();
    await press('Export with them…');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('takes no answer for an export that was closed, also of the same collection', async () => {
    const answers: ((check: object) => void)[] = [];
    http.checkExport.mockImplementation(() => new Promise(resolve => answers.push(resolve)));
    show();
    void openExport(ID);
    closeExport();
    void openExport(ID);
    answers[0]({ notes: [], literalSecrets: [], literalSecretCount: 0 });
    await Promise.resolve();
    await Promise.resolve();
    expect(useExportStore.getState().session?.check).toBeUndefined();
    closeExport();
  });

  it('lists two places of the same name', async () => {
    const complain = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    http.checkExport.mockResolvedValue({
      notes: [],
      literalSecrets: ['List', 'List'],
      literalSecretCount: 2
    });
    show();
    renderDialogs();
    await act(() => openExport(ID));
    expect(await screen.findAllByText('List')).toHaveLength(2);
    expect(complain).not.toHaveBeenCalled();
    complain.mockRestore();
    act(closeExport);
  });

  it('copies a request with its inherited sign-in, secrets as references', async () => {
    writeText.mockResolvedValue({ success: true });
    show({
      ...editRequest(blank, 'r1', r => ({ ...r, url: '{{baseUrl}}/a' })),
      auth: { kind: 'bearer', token: '{{apiToken}}' }
    });
    await copyAsCurl(REF);
    expect(writeText.mock.calls[0][0]).toContain('{{apiToken}}');
    expect(alert).not.toHaveBeenCalled();
  });

  it('leaves values to main, and says when nothing was copied', async () => {
    http.copyCurlWithValues.mockResolvedValue({ ok: false, message: '{{x}} has no value.' });
    show();
    chooseEnvironment(ID, 'e1');
    await copyAsCurl(REF, { withValues: true });
    expect(http.copyCurlWithValues.mock.calls[0][0]).toMatchObject({ environmentId: 'e1' });
    expect(writeText).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith({
      title: 'Nothing was copied',
      message: '{{x}} has no value.'
    });
  });
});

describe('a request as code', () => {
  const openCode = () => {
    show({
      ...editRequest(blank, 'r1', r => ({ ...r, url: '{{baseUrl}}/a' })),
      auth: { kind: 'bearer', token: '{{apiToken}}' }
    });
    act(() => openRequestCode(REF));
  };

  it('is shown in the chosen language, with references in place of secrets', async () => {
    openCode();
    render(
      <StrictMode>
        <TransferDialogs />
      </StrictMode>
    );
    const code = await screen.findByLabelText('The request as code');
    expect(code.textContent).toContain('await fetch(');
    expect(code.textContent).toContain('Bearer {{apiToken}}');
    expect(screen.getByText(/Values of variables and secrets are not in it/)).toBeTruthy();
    act(() => chooseCodeTarget('python'));
    await waitFor(() =>
      expect(screen.getByLabelText('The request as code').textContent).toContain('import requests')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy the code' }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('requests.request('))
    );
  });

  it('says that the scripts of the request are not in it', async () => {
    show({
      ...blank,
      items: blank.items.map(item => ({ ...item, scripts: { before: { text: 'sign()' } } }))
    });
    act(() => openRequestCode(REF));
    render(<TransferDialogs />);
    expect(await screen.findByText(/has scripts, which this code does not run/)).toBeTruthy();
  });

  it('says why a request cannot be written as code', async () => {
    show(editRequest(blank, 'r1', request => ({ ...request, url: 'ftp://a.test' })));
    act(() => openRequestCode(REF));
    render(<TransferDialogs />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/http/);
    expect(screen.queryByRole('button', { name: 'Copy the code' })).toBeNull();
  });
});
