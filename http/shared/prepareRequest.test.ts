import { expect, it } from 'vitest';
import { prepareRequest } from './prepareRequest';
import { createVariableScope } from './variables';

const prepare = (method: string) =>
  prepareRequest(
    { method, url: 'https://a.test', params: [], headers: [] },
    createVariableScope({})
  );

it('has the method as it goes out, in capitals', () => {
  expect(prepare(' purge ')).toMatchObject({ ok: true, request: { method: 'PURGE' } });
  expect(prepare('connect')).toMatchObject({ ok: false, problems: [{ kind: 'invalid-method' }] });
});
