// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const connection = vi.hoisted(() => ({ status: 'connected' }));
vi.mock('@host/renderer/query', () => ({
  useHostConnectionStatuses: () => ({ c1: connection.status }),
  connectHostConnection: vi.fn(),
  getHostConnection: () => ({ id: 'c1', name: 'Shop', environment: 'production' })
}));
vi.mock('@host/renderer/schemaObjects', () => ({ refreshSchema: vi.fn(() => Promise.resolve()) }));
vi.mock('@host/renderer/dialogs', () => ({
  hostDialogs: { alert: vi.fn(() => Promise.resolve()), confirm: vi.fn() }
}));
vi.mock('@host/renderer/tabs', () => ({ readTabPayload: vi.fn(), updateTabPayload: vi.fn() }));
vi.mock('@host/renderer/uiState', () => ({
  useThemeMode: () => 'dark',
  writeHostClipboardText: vi.fn(() => Promise.resolve({ success: true }))
}));
vi.mock('@host/renderer/sqlEditor', () => ({
  SqlEditor: ({ value, onChange }: { value: string; onChange: (text: string) => void }) => (
    <textarea data-testid="editor" value={value} onChange={event => onChange(event.target.value)} />
  )
}));
vi.mock('../mongo.api', () => ({ callMongo: vi.fn() }));

import { hostDialogs } from '@host/renderer/dialogs';
import { refreshSchema } from '@host/renderer/schemaObjects';
import { readTabPayload, updateTabPayload } from '@host/renderer/tabs';
import { hasUnsavedPipeline } from './pipelineTab';
import { writeHostClipboardText } from '@host/renderer/uiState';
import type { MongoPipelinePreview } from '@ext/dialect-mongodb/shared/pipelineOps';
import { closeNewCollection, useNewCollectionStore } from '../collections/newCollection.store';
import { callMongo } from '../mongo.api';
import { MongoPipelineTab } from './MongoPipelineTab';

const payload = { connectionId: 'c1', database: 'shop', collection: 'orders' };
const PREVIEW: MongoPipelinePreview = {
  documentEjsons: ['{"_id":{"$numberInt":"1"},"status":"open"}'],
  hasMore: false,
  isCutBySize: false
};

type Op = Parameters<typeof callMongo>[1];
let answers: Partial<Record<Op, (signal?: AbortSignal) => unknown>>;
const callsOf = (op: Op) => vi.mocked(callMongo).mock.calls.filter(([, called]) => called === op);
const pipelineCalls = () => [...callsOf('mongo.previewPipeline'), ...callsOf('mongo.runPipeline')];
const pipelinesOf = (op: Op) =>
  callsOf(op).map(([, , req]) => ('pipelineEjson' in req ? req.pipelineEjson : ''));

beforeEach(() => {
  vi.clearAllMocks();
  connection.status = 'connected';
  answers = {
    'mongo.previewPipeline': () => ({ kind: 'done', preview: PREVIEW }),
    'mongo.analyseSchema': () => new Promise(() => {})
  };
  vi.mocked(callMongo).mockImplementation(
    async (_connectionId, op, _req, options) => (await answers[op]?.(options?.signal)) as never
  );
});
afterEach(() => {
  cleanup();
  closeNewCollection();
});

async function openTab(text?: string) {
  render(
    <StrictMode>
      <MongoPipelineTab tabId="t" isActive payload={{ ...payload, text }} />
    </StrictMode>
  );
  return screen.findByTestId<HTMLTextAreaElement>('editor', undefined, { timeout: 10_000 });
}

const stage = (at: number) => within(screen.getAllByTestId('mongo-stage')[at]);
const showPreview = (at: number) =>
  fireEvent.click(stage(at).getByTestId('mongo-stage-preview-toggle'));
const change = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } });
const button = (testId: string) => screen.getByTestId<HTMLButtonElement>(testId);
/** Long enough for the delay before a preview, and then some. */
const pause = () => new Promise(resolve => setTimeout(resolve, 600));

const TWO_STAGES = '[\n  // open only\n  { $match: { status: "open" } },\n  { $limit: 5 }\n]';

describe('adding a stage', () => {
  it('goes on to its body, so that typing writes the stage', async () => {
    await openTab('[{ $limit: 5 }]');
    const add = screen.getByTestId('mongo-stage-add');
    fireEvent.click(add);
    const option = await screen.findByRole('option', { name: '$match' });
    fireEvent.pointerDown(option);
    fireEvent.pointerUp(option);
    fireEvent.click(option);
    const body = stage(1).getByTestId<HTMLTextAreaElement>('mongo-stage-body');
    await waitFor(() => expect(document.activeElement).toBe(body));
    expect([body.selectionStart, body.selectionEnd]).toEqual([0, body.value.length]);

    act(() => add.focus());
    expect(document.activeElement).toBe(add);
  });
});

describe('closing the tab', () => {
  it('loses only what someone wrote and made no view from', () => {
    const isLost = (state?: { text?: string; savedText?: string }) => {
      vi.mocked(readTabPayload).mockReturnValue(state && { ...payload, ...state });
      return hasUnsavedPipeline('t');
    };
    expect(isLost()).toBe(false);
    expect(isLost({})).toBe(false);
    expect(isLost({ text: ' [\n]; ' })).toBe(false);
    expect(isLost({ text: TWO_STAGES })).toBe(true);
    expect(isLost({ text: '[ // later' })).toBe(true);
    expect(isLost({ text: TWO_STAGES, savedText: TWO_STAGES })).toBe(false);
    expect(isLost({ text: TWO_STAGES, savedText: '[]' })).toBe(true);
  });
});

describe('on a read-only connection', () => {
  it('nothing that writes can be clicked, and the tab says why', async () => {
    const changeRefusal = 'This connection is read-only.';
    answers['mongo.listSearchIndexes'] = () => ({ kind: 'absent', changeRefusal });
    const editor = await openTab(TWO_STAGES);
    await waitFor(() => expect(button('mongo-pipeline-save-view').disabled).toBe(true));
    change(editor, '[{ $out: "copy" }]');
    expect((await screen.findByTestId('mongo-pipeline-read-only')).textContent).toContain(
      changeRefusal
    );
    expect(button('mongo-pipeline-run').disabled).toBe(true);
  });
});

describe('cards and text', () => {
  it('change together, and the text is saved with the tab', async () => {
    const editor = await openTab(TWO_STAGES);
    expect(screen.getByText('open only')).toBeTruthy();
    change(stage(1).getByTestId('mongo-stage-body'), '7');
    expect(editor.value).toBe(TWO_STAGES.replace('5', '7'));
    fireEvent.click(stage(1).getByTestId('mongo-stage-up'));
    expect(editor.value.indexOf('$limit')).toBeLessThan(editor.value.indexOf('$match'));

    change(editor, '[{ $skip: 2 }]');
    expect(screen.getAllByTestId('mongo-stage')).toHaveLength(1);
    const update = vi.mocked(updateTabPayload).mock.lastCall?.[2];
    expect(update?.({ ...payload } as never)).toMatchObject({ text: '[{ $skip: 2 }]' });
  });

  it('lock the cards while a change of one would lose text', async () => {
    const editor = await openTab(TWO_STAGES);
    change(editor, 'db.orders.find()');
    expect((await screen.findByTestId('mongo-pipeline-lock')).textContent).toContain(
      'those from before'
    );
    expect(screen.getAllByTestId('mongo-stage')).toHaveLength(2);
    expect(stage(0).getByTestId<HTMLButtonElement>('mongo-stage-remove').disabled).toBe(true);
    expect(stage(0).getByTestId<HTMLTextAreaElement>('mongo-stage-body').readOnly).toBe(true);
    expect(button('mongo-pipeline-copy').disabled).toBe(true);
    change(editor, TWO_STAGES);
    expect(screen.queryByTestId('mongo-pipeline-lock')).toBeNull();
  });

  it('say where a mistake is, in the card and in the text, once one stops typing', async () => {
    await openTab(TWO_STAGES);
    change(stage(0).getByTestId('mongo-stage-body'), '{ status: }');
    expect(screen.queryByTestId('mongo-stage-problem')).toBeNull();
    expect(screen.queryByTestId('mongo-pipeline-problem')).toBeNull();
    const inStage = await stage(0).findByTestId('mongo-stage-problem');
    expect(inStage.textContent).toContain('Line 1');
    expect(screen.getByTestId('mongo-pipeline-problem').textContent).toContain('Line 3');
    expect(button('mongo-pipeline-save-view').disabled).toBe(true);
  });
});

describe('a preview', () => {
  it('is a table, or JSON, and a document opens beside it until the pipeline changes', async () => {
    await openTab(TWO_STAGES);
    showPreview(1);
    const table = within(await screen.findByTestId('mongo-stage-preview-table'));
    fireEvent.doubleClick(table.getByText('open'));
    expect(screen.getByText('Document 1 after stage 2')).toBeTruthy();
    expect(screen.getByTestId('mongo-pipeline-document')).toBeTruthy();
    change(stage(1).getByTestId('mongo-stage-body'), '7');
    expect(screen.queryByTestId('mongo-pipeline-document')).toBeNull();

    fireEvent.click(stage(1).getByTestId('mongo-stage-preview-view'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'JSON' }));
    expect(screen.queryByTestId('mongo-stage-preview-table')).toBeNull();
  });

  it('runs the stages up to its own, and again after a change', async () => {
    await openTab(TWO_STAGES);
    await pause();
    expect(pipelineCalls()).toEqual([]);
    showPreview(0);
    await waitFor(() =>
      expect(stage(0).getByTestId('mongo-stage-preview-status').textContent).toBe('1 document.')
    );
    expect(pipelinesOf('mongo.previewPipeline')).toEqual(['[{"$match":{"status":"open"}}]']);

    const body = stage(0).getByTestId('mongo-stage-body');
    change(body, '{ status: "p" }');
    change(body, '{ status: "paid" }');
    await waitFor(() => expect(callsOf('mongo.previewPipeline')).toHaveLength(2));
    expect(pipelinesOf('mongo.previewPipeline').at(-1)).toBe('[{"$match":{"status":"paid"}}]');
  });

  it('says what it left out', async () => {
    answers['mongo.previewPipeline'] = () => ({
      kind: 'done',
      preview: { ...PREVIEW, hasMore: true, limitedAt: '$sort' }
    });
    await openTab('[{ $sort: { a: 1 } }]');
    showPreview(0);
    const status = stage(0).getByTestId('mongo-stage-preview-status');
    await waitFor(() => expect(status.textContent).toContain('The first 20 documents.'));
    expect(status.textContent).toContain('$sort got at most the first 10,000 documents');
  });

  it('stops on the button, when it closes and when the tab does', async () => {
    const signals: AbortSignal[] = [];
    answers['mongo.previewPipeline'] = signal => {
      if (signal) signals.push(signal);
      return new Promise(() => {});
    };
    await openTab(TWO_STAGES);
    showPreview(0);
    await waitFor(() => expect(signals).toHaveLength(1));
    fireEvent.click(stage(0).getByTestId('mongo-stage-preview-stop'));
    expect(signals[0].aborted).toBe(true);
    expect(stage(0).getByTestId('mongo-stage-preview-status').textContent).toBe('Stopped');

    fireEvent.click(stage(0).getByTestId('mongo-stage-preview-again'));
    await waitFor(() => expect(signals).toHaveLength(2));
    showPreview(0);
    expect(signals[1].aborted).toBe(true);

    showPreview(1);
    await waitFor(() => expect(signals).toHaveLength(3));
    cleanup();
    expect(signals[2].aborted).toBe(true);
  });

  it('never runs a stage that writes or is turned off', async () => {
    await openTab('[{ $limit: 1 }, { $out: "copy" }]');
    showPreview(1);
    expect(stage(1).getByTestId('mongo-stage-preview-refusal').textContent).toContain('$out');
    fireEvent.click(stage(0).getByTestId('mongo-stage-enabled'));
    showPreview(0);
    expect(stage(0).getByTestId('mongo-stage-preview-refusal').textContent).toContain('off');
    await pause();
    expect(pipelineCalls()).toEqual([]);
  });

  it('shows a failure, and waits for a connection', async () => {
    answers['mongo.previewPipeline'] = () => ({ kind: 'failed', message: 'unknown operator' });
    await openTab('[{ $match: { a: { $b: 1 } } }]');
    showPreview(0);
    const error = await stage(0).findByTestId('mongo-stage-preview-error');
    expect(error.textContent).toBe('unknown operator');
    cleanup();

    vi.mocked(callMongo).mockClear();
    connection.status = 'disconnected';
    await openTab(TWO_STAGES);
    showPreview(0);
    expect(stage(0).getByTestId('mongo-stage-preview-status').textContent).toBe('Not connected');
    await pause();
    expect(pipelineCalls()).toEqual([]);
  });
});

describe('the whole pipeline', () => {
  const OUT = '[{ $limit: 1 }, { $out: "copy" }]';

  it('runs only when it writes, and only after a yes', async () => {
    await openTab(TWO_STAGES);
    expect(screen.queryByTestId('mongo-pipeline-run')).toBeNull();
    change(screen.getByTestId('editor'), OUT);
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(false);
    fireEvent.click(button('mongo-pipeline-run'));
    await waitFor(() => expect(hostDialogs.confirm).toHaveBeenCalled());
    const question = JSON.stringify(vi.mocked(hostDialogs.confirm).mock.calls[0][0]);
    expect(question).toContain('$out replaces everything in \\"shop.copy\\".');
    expect(question).toContain('tagged PRODUCTION');
    expect(pipelineCalls()).toEqual([]);

    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(true);
    answers['mongo.runPipeline'] = () => ({ kind: 'done' });
    fireEvent.click(button('mongo-pipeline-run'));
    await screen.findByTestId('mongo-pipeline-outcome');
    expect(callsOf('mongo.runPipeline')[0][2]).toEqual({
      database: 'shop',
      collection: 'orders',
      pipelineEjson: '[{"$limit":{"$numberInt":"1"}},{"$out":"copy"}]',
      isConfirmed: true
    });
    const scope = { connectionId: 'c1', database: 'shop' };
    await waitFor(() => expect(refreshSchema).toHaveBeenCalledWith(scope));
  });

  it('can be stopped, and says so', async () => {
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(true);
    answers['mongo.runPipeline'] = signal =>
      new Promise(resolve => {
        const answer = { kind: 'stopped', message: 'Stopped. What is there stays.' };
        signal?.addEventListener('abort', () => resolve(answer));
      });
    await openTab(OUT);
    fireEvent.click(button('mongo-pipeline-run'));
    fireEvent.click(await screen.findByTestId('mongo-pipeline-stop'));
    const outcome = await screen.findByTestId('mongo-pipeline-outcome');
    expect(outcome.textContent).toBe('Stopped. What is there stays.');
    expect(outcome.getAttribute('role')).toBe('status');
  });

  it('leaves open what happened when a stopped run gives no answer', async () => {
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(true);
    answers['mongo.runPipeline'] = signal =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('Canceled.')));
      });
    await openTab('[{ $merge: "copy" }]');
    fireEvent.click(button('mongo-pipeline-run'));
    fireEvent.click(await screen.findByTestId('mongo-pipeline-stop'));
    const outcome = await screen.findByTestId('mongo-pipeline-outcome');
    expect(outcome.textContent).toBe(
      'Stopped. Documents that $merge had already changed stay changed. It may also have finished.'
    );
    expect(outcome.getAttribute('role')).toBe('status');
  });

  it('shows what a failed run says, and what is there now', async () => {
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(true);
    answers['mongo.runPipeline'] = () => ({ kind: 'unknown', message: 'Not confirmed.' });
    await openTab(OUT);
    fireEvent.click(button('mongo-pipeline-run'));
    const outcome = await screen.findByTestId('mongo-pipeline-outcome');
    expect(outcome.textContent).toBe('Not confirmed.');
    expect(outcome.getAttribute('role')).toBe('alert');
    await waitFor(() => expect(refreshSchema).toHaveBeenCalled());
  });

  it('opens the form for a view, without the stages that are off', async () => {
    await openTab('[{ $match: {} }, /* { $limit: 5 }, */ { $skip: 1 }]');
    fireEvent.click(button('mongo-pipeline-save-view'));
    const { request } = useNewCollectionStore.getState();
    expect(request?.view?.source).toBe('orders');
    expect(request?.view?.pipeline).toContain('$skip');
    expect(request?.view?.pipeline).not.toContain('$limit');
  });

  it('is copied as code', async () => {
    await openTab(TWO_STAGES);
    fireEvent.click(button('mongo-pipeline-copy'));
    fireEvent.click(await screen.findByText('Python'));
    await waitFor(() => expect(writeHostClipboardText).toHaveBeenCalled());
    expect(vi.mocked(writeHostClipboardText).mock.calls[0][0]).toContain(
      'client["shop"]["orders"].aggregate(pipeline)'
    );
  });
});

describe('the stages of Search', () => {
  /** Opens the list once and leaves it open. */
  const openList = () => fireEvent.click(screen.getByTestId('mongo-stage-add'));
  const offered = () => screen.queryAllByRole('option').map(option => option.textContent);

  it('are not offered where the server has no Search', async () => {
    answers['mongo.listSearchIndexes'] = () => ({ kind: 'absent' });
    await openTab();
    await waitFor(() => expect(callsOf('mongo.listSearchIndexes').length).toBeGreaterThan(0));
    openList();
    expect(offered()).toContain('$match');
    expect(offered()).not.toContain('$search');
  });

  it('are added at the front', async () => {
    answers['mongo.listSearchIndexes'] = () => ({ kind: 'listed', indexes: [] });
    const editor = await openTab('[{ $match: {} }]');
    openList();
    const option = await screen.findByRole('option', { name: '$search' });
    fireEvent.pointerDown(option);
    fireEvent.pointerUp(option);
    fireEvent.click(option);
    expect(editor.value.indexOf('$search')).toBeGreaterThan(0);
    expect(editor.value.indexOf('$search')).toBeLessThan(editor.value.indexOf('$match'));
    expect(screen.getAllByTestId('mongo-stage')).toHaveLength(2);
  });

  it('say so where they cannot work, and are not offered twice', async () => {
    answers['mongo.listSearchIndexes'] = () => ({ kind: 'listed', indexes: [] });
    await openTab('[{ $search: {} }, { $match: {} }]');
    expect(screen.queryByTestId('mongo-stage-misplaced')).toBeNull();
    fireEvent.click(stage(0).getByTestId('mongo-stage-down'));
    expect(stage(1).getByTestId('mongo-stage-misplaced').textContent).toBe(
      '$search can only be the first stage'
    );
    expect(button('mongo-pipeline-copy').disabled).toBe(true);
    openList();
    expect(offered()).toContain('$match');
    expect(offered()).not.toContain('$vectorSearch');
  });

  it('say in the preview when their index is missing', async () => {
    const note = 'This collection has no search index "default".';
    answers['mongo.previewPipeline'] = () => ({
      kind: 'done',
      preview: { ...PREVIEW, documentEjsons: [], note }
    });
    await openTab('[{ $search: { exists: { path: "a" } } }]');
    showPreview(0);
    await screen.findByText(`No documents. ${note}`);
  });
});
