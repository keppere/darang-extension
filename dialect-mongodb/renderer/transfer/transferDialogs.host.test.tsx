// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

vi.hoisted(() => {
  const handler: ProxyHandler<() => void> = {
    get: (_target, name) => (name === 'then' ? undefined : new Proxy(() => undefined, handler)),
    apply: () => Promise.resolve(null)
  };
  Object.assign(window, { electron: new Proxy(() => undefined, handler) });
});

vi.mock('@host/renderer/files', () => ({
  showSaveFileDialog: vi.fn(),
  showOpenFileDialog: vi.fn(),
  writeLocalFile: vi.fn(() => Promise.resolve())
}));
vi.mock('@host/renderer/query', () => ({ refreshHostDatabaseSchema: vi.fn() }));
vi.mock('@host/renderer/jobs', () => ({ runDialectJob: vi.fn(), cancelJob: vi.fn() }));
vi.mock('../mongo.api', () => ({ callMongo: vi.fn(), startMongoJob: vi.fn() }));

import { showOpenFileDialog, showSaveFileDialog, writeLocalFile } from '@host/renderer/files';
import { cancelJob, runDialectJob } from '@host/renderer/jobs';
import { refreshHostDatabaseSchema } from '@host/renderer/query';
import type { MongoImportPreview } from '@ext/dialect-mongodb/shared/transfer/ops';
import { callMongo, startMongoJob } from '../mongo.api';
import { transferCollectionItems } from './menuItems';
import { openExportDialog, openImportDialog, useTransferDialog } from './transferDialog.store';
import { TransferDialogs } from './TransferDialogs';
// Loaded here, so that no test waits for a dialog's code.
import './ExportDialog';
import './ImportDialog';

// ── The jobs ──

interface FakeJob {
  readonly jobId: string;
  readonly name: string;
  readonly req: Record<string, unknown>;
  readonly progress: (progress: unknown) => void;
  readonly end: (result: unknown) => void;
  readonly fail: (message: string) => void;
}

let jobs: FakeJob[];
const jobsOf = (name: string) => jobs.filter(job => job.name === name);
const lastJob = (name: string) => jobsOf(name).at(-1)!;

beforeEach(() => {
  vi.clearAllMocks();
  jobs = [];
  vi.mocked(startMongoJob).mockImplementation(async (_connectionId, name, req) => {
    return { jobId: JSON.stringify([name, req, jobs.length]) };
  });
  vi.mocked(cancelJob).mockResolvedValue(undefined);
  vi.mocked(runDialectJob).mockImplementation(async options => {
    const { jobId } = await options.start();
    const [name, req] = JSON.parse(jobId) as [string, Record<string, unknown>];
    return new Promise((resolve, reject) => {
      jobs.push({
        jobId,
        name,
        req,
        progress: progress => options.onProgress?.(progress as never),
        end: result => resolve(result as never),
        fail: message => reject(new Error(message))
      });
      options.onStarted?.(jobId);
    });
  });
  vi.mocked(callMongo).mockResolvedValue({
    documentEjsons: ['{"_id":"a","address":{"city":"x"},"tags":[]}']
  } as never);
});
afterEach(() => {
  cleanup();
  useTransferDialog.setState({ dialog: undefined });
});

const subject = { connectionId: 'c1', database: 'shop', collection: 'orders' };

function show(open: () => void) {
  open();
  return render(
    <StrictMode>
      <TransferDialogs />
    </StrictMode>
  );
}
const button = (testId: string) => screen.getByTestId<HTMLButtonElement>(testId);
const click = (element: HTMLElement) => act(async () => void fireEvent.click(element));
const pick = (name: string) => click(screen.getByRole('radio', { name }));

// ── Export ──

describe('the export dialog', () => {
  const run = async () => {
    vi.mocked(showSaveFileDialog).mockResolvedValue('/tmp/orders.jsonl');
    await click(button('mongo-export-start'));
    return lastJob('mongo.export');
  };

  it('exports the whole collection with all its types, and says where it is', async () => {
    show(() => openExportDialog(subject));
    await screen.findByTestId('mongo-export-dialog');
    const job = await run();
    expect(showSaveFileDialog).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: 'orders.jsonl' })
    );
    expect(job.req).toEqual({
      database: 'shop',
      collection: 'orders',
      source: { kind: 'find' },
      format: { kind: 'lines', isRelaxed: false },
      filePath: '/tmp/orders.jsonl'
    });
    await act(async () => job.progress({ documents: 1_200, bytes: 2_048 }));
    expect(screen.getByTestId('mongo-export-running').textContent).toContain('1,200 documents');
    const warnings = ['Some names were escaped.'];
    await act(async () => job.end({ outcome: 'finished', documents: 1, bytes: 10, warnings }));
    const finished = screen.getByTestId('mongo-export-finished').textContent;
    expect(finished).toContain('1 document exported');
    expect(finished).toContain('/tmp/orders.jsonl');
    expect(finished).toContain('Some names were escaped.');
    await click(button('mongo-transfer-close'));
    expect(screen.queryByTestId('mongo-export-dialog')).toBeNull();
  });

  it('does nothing when no file is chosen', async () => {
    show(() => openExportDialog(subject));
    await screen.findByTestId('mongo-export-dialog');
    vi.mocked(showSaveFileDialog).mockResolvedValue(undefined);
    await click(button('mongo-export-start'));
    expect(jobs).toEqual([]);
    expect(button('mongo-export-start').disabled).toBe(false);
  });

  it('starts from the query of the tab, and warns of what relaxed files lose', async () => {
    const query = {
      filterEjson: '{"n":{"$numberInt":"1"}}',
      sortEjson: '{"n":{"$numberInt":"-1"}}'
    };
    show(() => openExportDialog({ ...subject, query }));
    expect((await screen.findByTestId('mongo-export-query')).textContent).toBe(
      'Filter: { n: 1 }\nSort: { n: -1 }'
    );
    expect(screen.queryByTestId('mongo-export-relaxed-warning')).toBeNull();
    await click(screen.getByRole('checkbox'));
    expect(screen.getByTestId('mongo-export-relaxed-warning').textContent).toContain(
      'lose the types of numbers'
    );
    expect((await run()).req).toMatchObject({
      source: { kind: 'find', ...query },
      format: { kind: 'lines', isRelaxed: true }
    });
  });

  it('exports the result of a pipeline, once it can be read', async () => {
    show(() => openExportDialog(subject));
    await screen.findByTestId('mongo-export-dialog');
    await pick('Aggregation');
    const text = screen.getByTestId('mongo-export-pipeline');
    fireEvent.change(text, { target: { value: '[{ $limit: }]' } });
    expect(screen.getByTestId('mongo-export-pipeline-problem')).toBeTruthy();
    expect(button('mongo-export-start').disabled).toBe(true);
    fireEvent.change(text, { target: { value: '[{ $limit: 5 }]' } });
    expect((await run()).req).toMatchObject({
      source: { kind: 'aggregate', pipelineEjson: '[{"$limit":{"$numberInt":"5"}}]' }
    });
  });

  it('offers the fields for CSV, takes a typed one and states the rules', async () => {
    show(() => openExportDialog(subject));
    await screen.findByTestId('mongo-export-dialog');
    await pick('CSV');
    const fields = screen.getByTestId('mongo-export-fields');
    await within(fields).findByText('address.city');
    const checked = within(fields)
      .getAllByRole('checkbox')
      .map(box => box.getAttribute('aria-checked'));
    expect(checked).toEqual(['true', 'false', 'true', 'true']);
    const path = screen.getByTestId('mongo-export-field-path');
    fireEvent.change(path, { target: { value: ' tags.0 ' } });
    fireEvent.keyDown(path, { key: 'Enter' });
    expect(screen.getByTestId('mongo-export-csv-rule').textContent).toContain('apostrophe');
    expect((await run()).req.format).toEqual({
      kind: 'csv',
      fields: ['_id', 'address.city', 'tags', 'tags.0'],
      delimiter: ',',
      hasHeader: true
    });
  });

  it('needs a field for CSV', async () => {
    show(() => openExportDialog(subject));
    await screen.findByTestId('mongo-export-dialog');
    await pick('CSV');
    await within(screen.getByTestId('mongo-export-fields')).findByText('_id');
    await click(screen.getByRole('button', { name: 'None' }));
    expect(button('mongo-export-start').disabled).toBe(true);
  });

  it('refuses a pipeline that writes before a file is chosen', async () => {
    show(() => openExportDialog(subject));
    await screen.findByTestId('mongo-export-dialog');
    await pick('Aggregation');
    const text = screen.getByTestId('mongo-export-pipeline');
    fireEvent.change(text, { target: { value: '[{ $limit: 1 }, { $out: "stolen" }]' } });
    expect(screen.getByTestId('mongo-export-pipeline-problem').textContent).toContain(
      'An export only reads. Take $out out of the pipeline.'
    );
    expect(button('mongo-export-start').disabled).toBe(true);
  });

  it('says why a collection without documents gives no CSV file', async () => {
    vi.mocked(callMongo).mockResolvedValue({ documentEjsons: [] } as never);
    show(() => openExportDialog(subject));
    await screen.findByTestId('mongo-export-dialog');
    await pick('CSV');
    expect((await screen.findByTestId('mongo-export-no-field')).textContent).toContain(
      'no documents'
    );
  });

  it('warns of columns that an import would refuse', async () => {
    vi.mocked(callMongo).mockResolvedValue({
      documentEjsons: ['{"value":"x"}', '{"value":{"amount":"y"}}']
    } as never);
    show(() => openExportDialog(subject));
    await screen.findByTestId('mongo-export-dialog');
    await pick('CSV');
    expect((await screen.findByTestId('mongo-export-not-read-back')).textContent).toContain(
      '"value" cannot hold a value and also the field "value.amount"'
    );
    expect(button('mongo-export-start').disabled).toBe(false);
  });

  it('can be stopped but not closed while it runs', async () => {
    show(() => openExportDialog(subject));
    await screen.findByTestId('mongo-export-dialog');
    const job = await run();
    await click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(screen.getByTestId('mongo-export-running')).toBeTruthy();
    // Nor does another dialog take its place.
    openImportDialog(subject);
    expect(useTransferDialog.getState().dialog?.kind).toBe('export');
    await click(button('mongo-transfer-stop'));
    expect(cancelJob).toHaveBeenCalledExactlyOnceWith(job.jobId);
    expect(button('mongo-transfer-stop').disabled).toBe(true);
    await act(async () => job.end({ outcome: 'stopped', documents: 7, bytes: 10 }));
    expect(screen.getByTestId('mongo-export-stopped').textContent).toContain('No file was written');
  });

  it('stops a job that its dialog leaves behind', async () => {
    const view = show(() => openExportDialog(subject));
    await screen.findByTestId('mongo-export-dialog');
    const job = await run();
    view.unmount();
    expect(cancelJob).toHaveBeenCalledExactlyOnceWith(job.jobId);
  });
});

// ── Import ──

const LINES_PREVIEW: MongoImportPreview = {
  totalBytes: 100,
  format: 'lines',
  records: [
    { line: 1, text: '{ a: 1 }' },
    { line: 2, problem: 'It has the field "a" twice.' }
  ],
  fields: [{ path: 'a', types: 'Int32 (1)' }]
};
const CSV_PREVIEW: MongoImportPreview = {
  totalBytes: 100,
  format: 'csv',
  records: [],
  fields: [],
  csv: {
    delimiter: ',',
    hasHeader: true,
    hasGuards: false,
    columns: [
      { name: 'id', type: 'int' },
      { name: 'name', type: 'string' }
    ],
    rows: [['1', 'Ana']]
  }
};

describe('the import dialog', () => {
  const chooseFile = async (preview: MongoImportPreview, filePath = '/tmp/in.json') => {
    await screen.findByTestId('mongo-import-dialog');
    vi.mocked(showOpenFileDialog).mockResolvedValue(filePath);
    await click(button('mongo-import-choose-file'));
    await act(async () => jobsOf('mongo.importPreview').forEach(job => job.end(preview)));
  };
  const run = async () => {
    await click(button('mongo-import-start'));
    return lastJob('mongo.import');
  };
  const counts = { written: 0, skipped: 0, rejected: 0, unconfirmed: 0 };

  it('shows the start of the file, imports it and reports every count', async () => {
    const onWritten = vi.fn();
    show(() => openImportDialog({ ...subject, onWritten }));
    await screen.findByTestId('mongo-import-dialog');
    expect(button('mongo-import-start').disabled).toBe(true);
    await chooseFile(LINES_PREVIEW);
    expect(screen.getByTestId('mongo-import-records').textContent).toContain('{ a: 1 }');
    expect(screen.getByTestId('mongo-import-records').textContent).toContain('"a" twice');
    expect(screen.getByTestId('mongo-import-fields').textContent).toContain('Int32 (1)');

    const job = await run();
    expect(job.req).toEqual({
      database: 'shop',
      collection: 'orders',
      filePath: '/tmp/in.json',
      layout: { kind: 'lines' },
      existingIds: 'report',
      isNewCollection: false
    });
    await act(async () => job.progress({ ...counts, written: 3, bytesRead: 25, totalBytes: 100 }));
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('25');
    await act(async () =>
      job.end({
        ...counts,
        outcome: 'failed',
        message: 'connection lost',
        written: 2_000,
        rejected: 1,
        unconfirmed: 10,
        unconfirmedLines: { from: 5, to: 14 },
        rejections: [{ line: 2, reason: 'It has the field\n"a" twice.' }]
      })
    );
    const report = screen.getByTestId('mongo-import-report').textContent;
    expect(screen.getByTestId('mongo-import-written').textContent).toBe('2,000');
    expect(report).toContain('connection lost');
    expect(report).toContain('lines 5 and 14');
    expect(onWritten).toHaveBeenCalledTimes(1);
    expect(refreshHostDatabaseSchema).not.toHaveBeenCalled();

    vi.mocked(showSaveFileDialog).mockResolvedValue('/tmp/rejected.txt');
    await click(button('mongo-import-save-rejected'));
    expect(writeLocalFile).toHaveBeenCalledWith(
      '/tmp/rejected.txt',
      'Line 2: It has the field "a" twice.\n'
    );
  });

  it('makes a new collection from the menu of a database, and shows it in the tree', async () => {
    show(() => openImportDialog({ connectionId: 'c1', database: 'shop' }));
    await chooseFile(LINES_PREVIEW);
    expect(button('mongo-import-start').disabled).toBe(true);
    const name = screen.getByTestId('mongo-import-collection');
    fireEvent.change(name, { target: { value: 'system.users' } });
    expect(screen.getByRole('alert').textContent).toContain('System collections');
    expect(button('mongo-import-start').disabled).toBe(true);
    fireEvent.change(name, { target: { value: 'fresh' } });
    const job = await run();
    expect(job.req).toMatchObject({ collection: 'fresh', isNewCollection: true });
    await act(async () => job.end({ ...counts, outcome: 'finished', written: 1, rejections: [] }));
    expect(refreshHostDatabaseSchema).toHaveBeenCalledWith('c1', 'shop');
  });

  it('offers to take away the apostrophes it finds in a CSV file', async () => {
    show(() => openImportDialog(subject));
    const csv = { ...CSV_PREVIEW.csv!, hasGuards: true };
    await chooseFile({ ...CSV_PREVIEW, csv }, '/tmp/in.csv');
    expect(screen.getByRole('checkbox', { name: /apostrophe/ }).getAttribute('aria-checked')).toBe(
      'true'
    );
    expect((await run()).req.layout).toMatchObject({ isUnguarding: true });
  });

  it('names the collection it writes to, the file, and a name that is only a space', async () => {
    show(() => openImportDialog(subject));
    await chooseFile(LINES_PREVIEW, '/home/ada/a long way down/in.json');
    expect(screen.getByRole('dialog', { name: 'Import into orders' })).toBeTruthy();
    // In a part of its own, which is not cut.
    expect(within(screen.getByTestId('mongo-import-file')).getByText('in.json')).toBeTruthy();
    await pick('New collection');
    const name = screen.getByTestId('mongo-import-collection');
    fireEvent.change(name, { target: { value: 'fresh' } });
    expect(screen.getByRole('dialog', { name: 'Import into fresh' })).toBeTruthy();
    fireEvent.change(name, { target: { value: ' ' } });
    expect(screen.getByRole('alert').textContent).toContain('start or end with a space');
    expect(button('mongo-import-start').disabled).toBe(true);
  });

  it('lets the columns of a CSV file be named and left out', async () => {
    show(() => openImportDialog(subject));
    await chooseFile(CSV_PREVIEW, '/tmp/in.csv');
    const nameOf = (at: number) => screen.getByRole('textbox', { name: `Name of column ${at}` });
    expect(screen.getByTestId('mongo-import-columns').textContent).toContain('Ana');
    fireEvent.change(nameOf(2), { target: { value: 'id' } });
    expect(screen.getByTestId('mongo-import-columns-problem').textContent).toBe(
      'Two columns are named "id".'
    );
    expect(button('mongo-import-start').disabled).toBe(true);
    fireEvent.change(nameOf(2), { target: { value: 'person.name' } });
    expect((await run()).req.layout).toEqual({
      kind: 'csv',
      delimiter: ',',
      hasHeader: true,
      columns: [
        { name: 'id', type: 'int' },
        { name: 'person.name', type: 'string' }
      ],
      emptyCells: 'omit',
      isUnguarding: false
    });
  });

  it('looks at the file again when the format or the header changes, and drops older answers', async () => {
    show(() => openImportDialog(subject));
    await chooseFile(LINES_PREVIEW);
    await pick('CSV');
    const first = jobsOf('mongo.importPreview');
    expect(first.at(-1)?.req).toMatchObject({ filePath: '/tmp/in.json', format: 'csv' });
    expect(button('mongo-import-start').disabled).toBe(true);
    await act(async () => first.at(-1)?.end(CSV_PREVIEW));
    await click(screen.getByRole('checkbox', { name: 'Field names in the first row' }));
    expect(lastJob('mongo.importPreview').req).toMatchObject({
      format: 'csv',
      delimiter: ',',
      hasHeader: false
    });
    await act(async () => lastJob('mongo.importPreview').fail('gone'));
    expect(screen.getByTestId('mongo-import-preview-failed').textContent).toContain('gone');
  });

  it('refuses a file with nothing in it', async () => {
    show(() => openImportDialog(subject));
    const problem = 'The file is empty.';
    await chooseFile({ ...LINES_PREVIEW, records: [], fields: [], problem });
    expect(screen.getByTestId('mongo-import-file-problem').textContent).toBe(problem);
    expect(button('mongo-import-start').disabled).toBe(true);
  });

  it('says that documents may be written when a job that had begun ends without a report', async () => {
    show(() => openImportDialog(subject));
    await chooseFile(LINES_PREVIEW);
    const job = await run();
    await act(async () => job.progress({ ...counts, bytesRead: 0, totalBytes: 100 }));
    await act(async () => job.fail('The process ended.'));
    expect(screen.getByTestId('mongo-import-failed').textContent).toContain(
      'some documents may have been written'
    );
  });

  it('says that nothing was imported when it was refused', async () => {
    show(() => openImportDialog(subject));
    await chooseFile(LINES_PREVIEW);
    const job = await run();
    await act(async () => job.fail('"orders" is a view.'));
    expect(screen.getByTestId('mongo-import-failed').textContent).toBe(
      'Nothing was imported: "orders" is a view.'
    );
  });
});

// ── Menus ──

describe('the menu entries', () => {
  const items = (change: { collection?: string; database?: string } & Partial<typeof writable>) => {
    const { collection = 'orders', database = 'shop', ...state } = change;
    const ref = { connectionId: 'c1', database, collection };
    return transferCollectionItems(ref, { ...writable, ...state });
  };
  const writable = { isView: false, isReadOnly: false };
  const labels = (...change: Parameters<typeof items>) =>
    items(...change).map(({ label, disabled }) => [label, disabled ?? false]);

  it('import into and export a collection; a view and a system collection are only exported', () => {
    const exportOnly = [['Export Documents…', false]];
    expect(labels({})).toEqual([['Import Documents…', false], ...exportOnly]);
    expect(labels({ isReadOnly: true })).toEqual([
      ['Import Documents… (This connection is read-only)', true],
      ...exportOnly
    ]);
    expect(labels({ isView: true })).toEqual(exportOnly);
    expect(labels({ collection: 'system.views' })).toEqual(exportOnly);
    expect(labels({ database: 'config' })).toEqual(exportOnly);
  });

  it('open the dialogs', () => {
    items({})[1].onClick?.();
    expect(useTransferDialog.getState().dialog).toEqual({ kind: 'export', subject });
  });
});
