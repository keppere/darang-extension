import { expect, it } from 'vitest';
import { changeBodyKind } from './bodyKinds';
import type { HttpBody } from './collection.types';

it('keeps the text between the kinds that are text', () => {
  expect(changeBodyKind({ kind: 'json', text: '{}' }, 'text', {})).toEqual({
    kind: 'text',
    text: '{}'
  });
});

it('turns fields into parts and back, without the files', () => {
  const form: HttpBody = {
    kind: 'form',
    fields: [{ id: '1', name: 'a', value: 'b', enabled: false }]
  };
  const parts = changeBodyKind(form, 'multipart', {});
  expect(parts).toEqual({
    kind: 'multipart',
    parts: [{ kind: 'text', id: '1', name: 'a', value: 'b', enabled: false }]
  });
  expect(changeBodyKind(parts, 'form', {})).toEqual(form);
  const file: HttpBody = {
    kind: 'multipart',
    parts: [{ kind: 'file', id: '2', name: 'f', path: '/x' }]
  };
  expect(changeBodyKind(file, 'form', {})).toEqual({ kind: 'form', fields: [] });
});

it('brings back what a kind held before', () => {
  const before: HttpBody = { kind: 'form', fields: [{ id: '1', name: 'a', value: 'b' }] };
  expect(changeBodyKind({ kind: 'json', text: '{}' }, 'form', { form: before })).toBe(before);
  expect(changeBodyKind(before, 'none', {})).toBeUndefined();
});
