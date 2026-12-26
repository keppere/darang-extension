// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { httpApi, allowed, documents, connections, flushCollection } = vi.hoisted(() => {
  const allowed = new Set<string>();
  return {
    allowed,
    documents: [{ id: 'c1', type: 'http-collection', name: 'Shop', content: '' }],
    connections: new Map([
      ['db', { id: 'db', name: 'Shop database', dialect: 'postgres' }],
      ['cache', { id: 'cache', name: 'Cache', dialect: 'redis' }]
    ]),
    flushCollection: vi.fn(async () => undefined),
    httpApi: {
      checkScripts: vi.fn(async (texts: string[]) => texts.map(text => allowed.has(text))),
      allowScripts: vi.fn(async (texts: string[]) => texts.forEach(text => allowed.add(text)))
    }
  };
});
vi.mock('@ext/http/renderer/http.api', () => ({ httpApi }));
vi.mock('@host/renderer/cloudDocuments', () => ({
  getScopedCloudDocuments: () => documents,
  openHostCloudDocumentTab: vi.fn()
}));
vi.mock('@host/renderer/query', () => ({
  getHostConnection: (id: string) => connections.get(id)
}));
vi.mock('@host/renderer/dialects', () => ({
  isQueriedInSql: (dialect: string) => dialect === 'postgres'
}));
vi.mock('../collections/collectionTabs', () => ({ showInCollection: vi.fn() }));
vi.mock('../collections/collectionSync', () => ({ whenLoaded: async () => undefined }));
vi.mock('../collections/collectionAutosave', () => ({ flushCollection }));

import type { DraftHttpChecksAction, DraftHttpScriptAction } from '@ext/http/shared/ai';
import type { HttpRequestItem } from '@ext/http/shared/collection.types';
import { emptyCollection } from '@ext/http/shared/collectionDocument';
import { addRequest, editRequestItem, findRequest } from '@ext/http/shared/collectionEdits';
import { MAX_CHECKS } from '@ext/http/shared/checks/prepareChecks';
import {
  editCollection,
  getOpenCollection,
  showCollection,
  useCollectionsStore
} from '../collections/collections.store';
import { ensureScriptsAllowed } from '../request/scripts/allowScripts';
import { useScriptReviews } from '../request/scripts/scriptReview.store';
import { noteTyped } from '../request/scripts/typedScripts';
import { runDraftHttpChecks, runDraftHttpScript } from './draftActions';
import { DraftHost } from './DraftHost';
import { useDrafts } from './drafts.store';

const PLACE = { collectionId: 'c1', requestId: 'r1' };
const now = (): HttpRequestItem => {
  const collection = getOpenCollection('c1')?.collection;
  const item = collection && findRequest(collection, 'r1');
  if (!item) throw new Error('The request is gone.');
  return item;
};
const change = (edit: (item: HttpRequestItem) => HttpRequestItem) =>
  act(() => editCollection('c1', collection => editRequestItem(collection, 'r1', edit)));
const press = async (testId: string) =>
  act(async () => void fireEvent.click(await screen.findByTestId(testId)));

const proposeChecks = (more: Partial<DraftHttpChecksAction>) =>
  runDraftHttpChecks({ type: 'draft_http_checks', ...PLACE, ...more });
const proposeScript = (script: string, more: Partial<DraftHttpScriptAction> = {}) =>
  runDraftHttpScript({ type: 'draft_http_script', ...PLACE, phase: 'after', script, ...more });

const STATUS = { kind: 'status', operator: 'equals', expected: '200' } as const;
const DATABASE = {
  kind: 'database',
  connectionId: 'db',
  query: 'SELECT * FROM orders\nWHERE id = :id',
  measure: 'row-count',
  operator: 'equals',
  expected: '1'
} as const;

beforeEach(() => {
  allowed.clear();
  vi.clearAllMocks();
  const collection = addRequest(emptyCollection(), { id: 'r1', name: 'Add an order' });
  showCollection('c1', { name: 'Shop', collection } as never);
  render(
    <StrictMode>
      <DraftHost />
    </StrictMode>
  );
});
afterEach(() => {
  cleanup();
  useDrafts.setState({ waiting: [] });
  useCollectionsStore.setState({ open: {}, problems: {} });
});

describe('draft_http_checks', () => {
  it('shows them in words next to what is there, and adds them after a yes', async () => {
    const present = { id: 'old', kind: 'time', expected: '500' } as const;
    change(item => ({ ...item, checks: [present] }));
    const running = proposeChecks({
      checks: [STATUS, DATABASE],
      captures: [{ kind: 'body', path: '$.id', variable: 'orderId' }]
    });
    const added = await screen.findByTestId('http-draft-new');
    expect(added.textContent).toContain('Status is 200');
    expect(added.textContent).toContain('Shop database');
    expect(added.textContent).toContain(DATABASE.query);
    expect(added.textContent).toContain('Save $.id of the JSON body as {{orderId}}');
    expect(screen.getByTestId('http-draft-present').textContent).toContain('500');
    expect(now().checks).toEqual([present]);
    await press('http-draft-accept');
    expect(await running).toMatchObject({ checks: 2, captures: 1 });
    expect(now().checks).toMatchObject([
      present,
      STATUS,
      { kind: 'database', query: { text: DATABASE.query } }
    ]);
    expect(now().captures).toMatchObject([{ variable: 'orderId' }]);
    expect(flushCollection).toHaveBeenCalledWith('c1');
  });

  it('adds nothing after a no, which has the focus', async () => {
    const running = proposeChecks({ checks: [STATUS] });
    const cancel = await screen.findByTestId('http-draft-cancel');
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    await press('http-draft-cancel');
    expect(await running).toBe('cancelled');
    expect(now().checks ?? []).toEqual([]);
  });

  it.each<[string, Partial<DraftHttpChecksAction>, string]>([
    [
      'a typed credential',
      {
        checks: [{ kind: 'header', name: 'Authorization', operator: 'equals', expected: 'abc123' }]
      },
      'password, token or key'
    ],
    [
      'a credential in a query',
      { checks: [{ ...DATABASE, query: "SELECT 1 FROM u WHERE password = 'hunter2'" }] },
      'password, token or key'
    ],
    ['an unknown connection', { checks: [{ ...DATABASE, connectionId: 'no' }] }, 'not found'],
    [
      'a connection without SQL',
      { checks: [{ ...DATABASE, connectionId: 'cache' }] },
      'not asked in SQL'
    ],
    [
      'a variable that no reply may set',
      { captures: [{ kind: 'body', path: '$.a', variable: 'baseUrl' }] },
      'cannot take a value'
    ],
    ['an unknown request', { requestId: 'no', checks: [STATUS] }, 'no request'],
    ['too many', { checks: Array.from({ length: MAX_CHECKS + 1 }, () => STATUS) }, 'at most']
  ])('refuses %s without asking', async (_what, draft, message) => {
    await expect(proposeChecks(draft)).rejects.toThrow(message);
    expect(useDrafts.getState().waiting).toEqual([]);
    expect(now().checks ?? []).toEqual([]);
  });
});

describe('draft_http_script', () => {
  const askToSend = async () => {
    const answer = ensureScriptsAllowed([now()], 'send');
    await waitFor(() => expect(useScriptReviews.getState().waiting).toHaveLength(1));
    await act(async () => useScriptReviews.getState().waiting[0].answer(false));
    return answer;
  };
  const accept = async (script: string) => {
    const running = proposeScript(script);
    await press('http-draft-accept');
    return running;
  };

  it('shows the whole script, and saves it only after a yes', async () => {
    const running = proposeScript('check("a", true)\n// the end');
    expect((await screen.findByTestId('http-script-to-read')).textContent).toContain('// the end');
    expect(screen.queryByTestId('http-draft-replaced')).toBeNull();
    expect(now().scripts?.after).toBeUndefined();
    await press('http-draft-accept');
    expect(await running).toMatchObject({ runsAfterUserAllowsIt: true });
    expect(now().scripts?.after?.text).toBe('check("a", true)\n// the end');
  });

  it('is asked about at the next send, as a script from elsewhere', async () => {
    await accept('drafted-1');
    expect(await askToSend()).toBe(false);
    expect(httpApi.allowScripts).not.toHaveBeenCalled();
  });

  it('is asked about also where the user had typed the same text', async () => {
    noteTyped('r1/after', '', 'drafted-2');
    await accept('drafted-2');
    expect(await askToSend()).toBe(false);
  });

  it('is not allowed by an undo, a redo or an edit', async () => {
    noteTyped('r1/after', '', 'own-1');
    change(item => ({ ...item, scripts: { after: { text: 'own-1' } } }));
    await accept('drafted-3');
    const editTo = (text: string) => {
      noteTyped('r1/after', now().scripts?.after?.text ?? '', text);
      change(item => ({ ...item, scripts: { after: { text } } }));
    };
    editTo('drafted-3 edited');
    expect(await askToSend()).toBe(false);
    editTo('drafted-3');
    expect(await askToSend()).toBe(false);
    editTo('own-1');
    editTo('drafted-3');
    expect(await askToSend()).toBe(false);
    editTo('');
    editTo('drafted-3');
    expect(await askToSend()).toBe(false);
    expect(httpApi.allowScripts).not.toHaveBeenCalled();
  });

  it('shows the script it replaces, and keeps it after a no', async () => {
    change(item => ({ ...item, scripts: { after: { text: 'the old one' } } }));
    const running = proposeScript('the new one');
    expect((await screen.findByTestId('http-draft-replaced')).textContent).toContain('the old one');
    await press('http-draft-cancel');
    expect(await running).toBe('cancelled');
    expect(now().scripts?.after?.text).toBe('the old one');
  });

  it('replaces nothing that changed while the question was open', async () => {
    const running = proposeScript('the new one');
    const refused = expect(running).rejects.toThrow('was changed');
    await screen.findByTestId('http-draft-accept');
    change(item => ({ ...item, scripts: { after: { text: 'from another device' } } }));
    await press('http-draft-accept');
    await refused;
    expect(now().scripts?.after?.text).toBe('from another device');
  });

  it('refuses one with nothing in it, and one for a request that became a WebSocket meanwhile', async () => {
    await expect(proposeScript(' \n ')).rejects.toThrow('nothing in that script');
    const proposed = proposeScript('1');
    await screen.findByTestId('http-draft-accept');
    change(item => ({ ...item, request: { ...item.request, socket: { protocols: [] } } }));
    const refused = expect(proposed).rejects.toThrow('WebSocket');
    await press('http-draft-accept');
    await refused;
    expect(now().scripts?.after).toBeUndefined();
  });

  it('names what cannot be seen in the name of the request', async () => {
    change(item => ({ ...item, name: 'Add \u202Eredro' }));
    const proposed = proposeScript('1');
    expect((await screen.findByTestId('http-script-to-read')).textContent).toContain('⟨U+202E⟩');
    await press('http-draft-cancel');
    await proposed;
  });

  it('refuses a typed credential, and a script after the reply of a WebSocket', async () => {
    await expect(proposeScript(`const token = 'abc123'`)).rejects.toThrow('password, token or key');
    change(item => ({ ...item, request: { ...item.request, socket: {} } }));
    await expect(proposeScript('1')).rejects.toThrow('WebSocket');
    expect(useDrafts.getState().waiting).toEqual([]);
  });
});
