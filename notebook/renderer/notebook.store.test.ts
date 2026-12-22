// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import type { EditorState } from '@tiptap/pm/state';
import type { NotebookDocument } from '@ext/notebook/shared/notebookTypes';
import { validateNotebookJson } from '@ext/notebook/renderer/notebookSerialization';
import {
  parseNotebookMarkdown,
  serializeNotebookMarkdown
} from '@ext/notebook/renderer/notebookSchema';
import { useNotebookStore } from './notebook.store';

const sampleV2 = (title = 'Sample', text = 'Hello'): NotebookDocument => ({
  version: 2,
  title,
  doc: {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }]
  },
  createdAt: '2026-11-26T10:00:00.000Z',
  updatedAt: '2026-11-26T10:00:00.000Z'
});

beforeEach(() => {
  useNotebookStore.setState({
    notebooks: {},
    savedHashes: {},
    loadErrors: {},
    saveErrors: {},
    editorStates: {},
    pendingTitleFocusTabIds: {},
    navHistory: {},
    navEpochs: {}
  });
});

describe('notebook load errors', () => {
  it('a load error leaves no document, so nothing can be saved for the tab', () => {
    const s = useNotebookStore.getState();
    s.setLoadError('t1', 'The file is not valid JSON');
    expect(useNotebookStore.getState().loadErrors.t1).toBe('The file is not valid JSON');
    expect(useNotebookStore.getState().getDocument('t1')).toBeUndefined();
    expect(useNotebookStore.getState().isDirty('t1')).toBe(false);
  });

  it('clearLoadError, loadNotebook, replaceNotebookFromRemote, createNotebook and removeNotebook each clear it', () => {
    const s = useNotebookStore.getState();
    for (const act of [
      () => useNotebookStore.getState().clearLoadError('t1'),
      () => useNotebookStore.getState().loadNotebook('t1', sampleV2()),
      () => useNotebookStore.getState().replaceNotebookFromRemote('t1', sampleV2()),
      () => useNotebookStore.getState().createNotebook('t1'),
      () => useNotebookStore.getState().removeNotebook('t1')
    ]) {
      s.setLoadError('t1', 'boom');
      act();
      expect(useNotebookStore.getState().loadErrors.t1).toBeUndefined();
    }
  });
});

describe('loadNotebook and canonical dirty tracking', () => {
  it('opens a migrated v1 document clean in memory until the first actual edit', () => {
    const migrated = validateNotebookJson(
      JSON.stringify({
        version: 1,
        metadata: { title: 'Legacy' },
        cells: [{ id: 'c1', type: 'query', source: 'SELECT 1;' }]
      }),
      'cloud'
    );
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) return;

    useNotebookStore.getState().loadNotebook('t1', migrated.doc);
    expect(useNotebookStore.getState().getDocument('t1')?.title).toBe('Legacy');
    expect(useNotebookStore.getState().isDirty('t1')).toBe(false);

    // Setting identical title/doc does not mark dirty even though updatedAt changes.
    useNotebookStore.getState().setNotebookTitle('t1', 'Legacy');
    expect(useNotebookStore.getState().isDirty('t1')).toBe(false);

    // Actual edit marks dirty, and markSaved clears it.
    useNotebookStore.getState().setNotebookTitle('t1', 'Renamed');
    expect(useNotebookStore.getState().isDirty('t1')).toBe(true);

    useNotebookStore.getState().markSaved('t1');
    expect(useNotebookStore.getState().isDirty('t1')).toBe(false);
  });

  it('createNotebook starts dirty with an empty v2 doc', () => {
    useNotebookStore.getState().createNotebook('t1', 'New Note');
    const doc = useNotebookStore.getState().getDocument('t1');
    expect(doc?.version).toBe(2);
    expect(doc?.title).toBe('New Note');
    expect(doc?.doc).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });
    expect(useNotebookStore.getState().isDirty('t1')).toBe(true);
  });

  it('appendDoc appends ProseMirror blocks and syncNotebookTitle rebases clean hashes cleanly', () => {
    useNotebookStore.getState().loadNotebook('t1', sampleV2('Note', 'First'));
    useNotebookStore
      .getState()
      .appendDoc('t1', parseNotebookMarkdown('## Added\n\n```sql\nSELECT 1;\n```'));
    expect(useNotebookStore.getState().isDirty('t1')).toBe(true);
    const md = serializeNotebookMarkdown(useNotebookStore.getState().getDocument('t1')!.doc);
    expect(md).toContain('First');
    expect(md).toContain('## Added');
    expect(md).toContain('SELECT 1;');

    useNotebookStore.getState().markSaved('t1');
    expect(useNotebookStore.getState().isDirty('t1')).toBe(false);

    // Persisted rename keeps clean doc clean
    useNotebookStore.getState().syncNotebookTitle('t1', 'Cloud Renamed', { persisted: true });
    expect(useNotebookStore.getState().getDocument('t1')?.title).toBe('Cloud Renamed');
    expect(useNotebookStore.getState().isDirty('t1')).toBe(false);

    // Persisted rename preserves dirty state when body is already edited
    useNotebookStore.getState().appendDoc('t1', parseNotebookMarkdown('Unsaved tail'));
    expect(useNotebookStore.getState().isDirty('t1')).toBe(true);
    useNotebookStore.getState().syncNotebookTitle('t1', 'Renamed Again', { persisted: true });
    expect(useNotebookStore.getState().getDocument('t1')?.title).toBe('Renamed Again');
    expect(useNotebookStore.getState().isDirty('t1')).toBe(true);
  });

  it('stashes, takes, and drops cold EditorState cleanly', () => {
    useNotebookStore.getState().loadNotebook('t1', sampleV2());
    const fakeState = { doc: {} } as EditorState;
    useNotebookStore.getState().stashEditorState('t1', fakeState);
    expect(useNotebookStore.getState().takeEditorState('t1')).toBe(fakeState);
    expect(useNotebookStore.getState().takeEditorState('t1')).toBeUndefined();

    useNotebookStore.getState().stashEditorState('t1', fakeState);
    useNotebookStore.getState().replaceNotebookFromRemote('t1', sampleV2('Remote', 'Updated'));
    expect(useNotebookStore.getState().takeEditorState('t1')).toBeUndefined();
    expect(useNotebookStore.getState().isDirty('t1')).toBe(false);
  });

  it('appendDoc keeps a single empty paragraph if it has a block colour', () => {
    useNotebookStore.getState().loadNotebook('t1', {
      version: 2,
      title: 'Coloured Empty',
      doc: { type: 'doc', content: [{ type: 'paragraph', attrs: { blockBackground: 'yellow' } }] },
      createdAt: '2026-11-26T10:00:00.000Z',
      updatedAt: '2026-11-26T10:00:00.000Z'
    });
    useNotebookStore.getState().appendDoc('t1', parseNotebookMarkdown('Appended'));
    expect(useNotebookStore.getState().getDocument('t1')?.doc.content).toHaveLength(2);
  });

  it('navigateToDocument and navigateToLoadError update history, bump navEpochs, and clean up on removeNotebook', () => {
    const store = useNotebookStore.getState();
    store.loadNotebook('t1', sampleV2('First', 'One'));
    store.stashEditorState('t1', { doc: {} } as EditorState);
    store.setSaveError('t1', 'previous error');

    const history1 = {
      entries: [{ docId: 'd1' }, { docId: 'd2', viaParentDocId: 'd1' }],
      index: 1
    };
    store.navigateToDocument('t1', sampleV2('Second', 'Two'), {
      history: history1,
      focusTitle: true
    });

    let state = useNotebookStore.getState();
    expect(state.getDocument('t1')?.title).toBe('Second');
    expect(state.isDirty('t1')).toBe(false);
    expect(state.saveErrors.t1).toBeUndefined();
    expect(state.takeEditorState('t1')).toBeUndefined();
    expect(state.navHistory.t1).toEqual(history1);
    expect(state.navEpochs.t1).toBe(1);
    expect(state.consumeTitleFocus('t1')).toBe(true);

    const history2 = { entries: history1.entries, index: 0 };
    store.navigateToLoadError('t1', 'Corrupt target', history2);
    state = useNotebookStore.getState();
    expect(state.getDocument('t1')).toBeUndefined();
    expect(state.loadErrors.t1).toBe('Corrupt target');
    expect(state.navHistory.t1).toEqual(history2);
    expect(state.navEpochs.t1).toBe(2);

    store.removeNotebook('t1');
    state = useNotebookStore.getState();
    expect(state.navHistory.t1).toBeUndefined();
    expect(state.navEpochs.t1).toBeUndefined();
  });
});
