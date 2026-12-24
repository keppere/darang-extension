import { describe, expect, it } from 'vitest';
import {
  EMPTY_SEARCH_INDEX_FORM,
  readSearchIndexForm,
  searchIndexFormReducer,
  type SearchIndexFormAction
} from './searchIndexForm';

const formAfter = (...actions: SearchIndexFormAction[]) =>
  actions.reduce(searchIndexFormReducer, EMPTY_SEARCH_INDEX_FORM);
const setText = (field: 'name' | 'definition', text: string) =>
  ({ type: 'setText', field, text }) as const;

describe('the New Search Index form', () => {
  it('starts with an index that takes every field, and can be sent as it is', () => {
    expect(readSearchIndexForm(EMPTY_SEARCH_INDEX_FORM)).toEqual({
      ok: true,
      request: {
        kind: 'search',
        index: 'default',
        definitionEjson: '{"mappings":{"dynamic":true}}'
      }
    });
  });

  it('changes what was not written by hand with the kind', () => {
    const vector = formAfter({ type: 'setKind', kind: 'vectorSearch' });
    expect(vector.name).toBe('vector_index');
    expect(readSearchIndexForm(vector)).toMatchObject({ ok: true });
    expect(searchIndexFormReducer(vector, { type: 'setKind', kind: 'search' })).toEqual(
      EMPTY_SEARCH_INDEX_FORM
    );

    const written = formAfter(setText('name', 'mine'), { type: 'setKind', kind: 'vectorSearch' });
    expect(written.name).toBe('mine');
    expect(written.definition).toBe(vector.definition);
  });

  it('says what is missing or wrong', () => {
    const problemsOf = (...actions: SearchIndexFormAction[]) => {
      const result = readSearchIndexForm(formAfter(...actions));
      return result.ok ? {} : result.problems;
    };
    expect(problemsOf(setText('name', ' '), setText('definition', ' '))).toEqual({
      name: 'Write a name',
      definition: 'Write a definition'
    });
    expect(problemsOf(setText('definition', '{ mappings: '))).toEqual({
      definition: expect.stringMatching(/^Line 1, column/)
    });
    expect(problemsOf(setText('definition', '5')).definition).toContain('{ mappings: {');
    expect(
      problemsOf({ type: 'setKind', kind: 'vectorSearch' }, setText('definition', '5')).definition
    ).toContain('{ fields: [');
  });
});
