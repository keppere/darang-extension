// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const api: unknown = new Proxy(() => Promise.resolve({ success: true, data: null }), {
    get: (_target, prop) => (prop === 'then' ? undefined : api)
  });
  Object.assign(window, { electron: api });
});

import { hasSameValues } from './sendRequest';

const value = (text: string) => ({ id: 'v1', name: 'baseUrl', value: text, enabled: true });

it('takes an empty value that became a reference for the same, and nothing else that changed', () => {
  expect(hasSameValues([value('')], [value('{{TOKEN}}')])).toBe(true);
  expect(hasSameValues([value('')], [value('')])).toBe(true);
  // Filled in on another device while the question was open.
  expect(hasSameValues([value('')], [value('https://elsewhere.example')])).toBe(false);
  expect(hasSameValues([value('')], [value('https://{{TOKEN}}')])).toBe(false);
  expect(hasSameValues([value('a')], [value('{{TOKEN}}')])).toBe(false);
});
