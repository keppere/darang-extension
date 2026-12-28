// @vitest-environment happy-dom
import { StrictMode, useReducer } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@host/renderer/query', () => ({
  useHostConnectionStatuses: () => ({ c1: 'connected' })
}));
vi.mock('../mongo.api', () => ({ callMongo: vi.fn() }));

import { readObjectText } from '@ext/dialect-mongodb/shared/mongoFilterText';
import { createSchemaAnalyser } from '@ext/dialect-mongodb/shared/schemaAnalyser';
import { createDocumentsState, documentsReducer } from '../documents/documentsState';
import { MongoFilterBar } from '../documents/MongoFilterBar';
import { callMongo } from '../mongo.api';
import { forgetSchemas } from '../schema/schemaCache';

const target = { connectionId: 'c1', database: 'shop', collection: 'orders' };
const onRun = vi.fn();

function FilterBar() {
  const [state, dispatch] = useReducer(documentsReducer, undefined, () => createDocumentsState());
  return (
    <MongoFilterBar
      target={target}
      state={state}
      isLoading={false}
      isConnected
      badges={null}
      moreItems={[]}
      onAdd={() => undefined}
      dispatch={action => {
        if (action.type === 'run') onRun(state.draft.filter);
        dispatch(action);
      }}
    />
  );
}

const field = (name = 'filter') => screen.getByTestId<HTMLTextAreaElement>(`mongo-query-${name}`);
const options = () => screen.queryAllByRole('option').map(option => option.firstChild?.textContent);
const press = (key: string, more: object = {}) => fireEvent.keyDown(field(), { key, ...more });

/** `|` is the cursor. */
function type(marked: string, name?: string) {
  const value = marked.replace('|', '');
  const cursor = marked.indexOf('|');
  const input = field(name);
  fireEvent.change(input, { target: { value, selectionStart: cursor, selectionEnd: cursor } });
}
const shown = () => {
  const { value, selectionStart } = field();
  return `${value.slice(0, selectionStart)}|${value.slice(selectionStart)}`;
};

beforeEach(async () => {
  vi.clearAllMocks();
  forgetSchemas({ connectionId: 'c1' });
  const analyser = createSchemaAnalyser();
  const order = readObjectText('{ status: "open", address: { city: "Oslo" } }');
  if (order.ok && order.object) analyser.add([order.object]);
  vi.mocked(callMongo).mockResolvedValue({
    schema: analyser.schema(),
    examples: [],
    budget: 'small',
    source: 'first',
    hasValidator: false
  } as never);
  render(
    <StrictMode>
      <FilterBar />
    </StrictMode>
  );
});
afterEach(cleanup);

async function focusAndLoad() {
  fireEvent.focus(field());
  type('{ |');
  await waitFor(() => expect(options()).toContain('status'));
}

describe('completion in the filter bar', () => {
  it('reads the small schema once a field is used, not before', async () => {
    expect(callMongo).not.toHaveBeenCalled();
    await focusAndLoad();
    expect(vi.mocked(callMongo).mock.lastCall?.[2]).toMatchObject({ budget: 'small' });
  });

  it('takes the first item with Tab, puts the cursor behind it and goes on to operators', async () => {
    await focusAndLoad();
    type('{ ci|');
    expect(options()).toEqual(['address.city']);
    press('Tab');
    expect(shown()).toBe('{ "address.city": |');
    expect(options()).toContain('$in');
    type('{ "address.city": $i|');
    press('Tab');
    expect(shown()).toBe('{ "address.city": { $in: [|] }');
  });

  it('runs on Enter, unless the arrows chose an item', async () => {
    await focusAndLoad();
    type('{ st|');
    press('ArrowDown');
    expect(field().getAttribute('aria-activedescendant')).toBeTruthy();
    press('Enter');
    expect(shown()).toBe('{ status: |');
    expect(onRun).not.toHaveBeenCalled();
    press('Enter');
    expect(onRun).toHaveBeenCalledWith('{ status: ');
    expect(options()).toEqual([]);
  });

  it('closes on Escape and when the cursor leaves, and opens on Ctrl+Space', async () => {
    await focusAndLoad();
    press('Escape');
    expect(options()).toEqual([]);
    press(' ', { ctrlKey: true });
    expect(options()).toContain('status');
    press('ArrowLeft');
    expect(options()).toEqual([]);
    type('{ s|');
    fireEvent.blur(field());
    expect(options()).toEqual([]);
  });

  it('takes an item with the mouse', async () => {
    await focusAndLoad();
    fireEvent.click(screen.getByText('status'));
    expect(shown()).toBe('{ status: |');
  });

  it('offers fields and no operators for a sort, and nothing for a collation', async () => {
    await focusAndLoad();
    fireEvent.click(screen.getByTestId('mongo-query-options'));
    press('Escape');
    type('{ |', 'sort');
    expect(options()).toEqual(['status', 'address', 'address.city']);
    type('{ |', 'collation');
    fireEvent.blur(field('sort'));
    expect(options()).toEqual([]);
  });

  it('leaves Tab alone when there is nothing to offer', async () => {
    await focusAndLoad();
    type('{ status: "x|');
    expect(press('Tab')).toBe(true);
  });
});
