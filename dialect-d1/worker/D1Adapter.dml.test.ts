import { describe, it, expect, vi } from 'vitest';
import { D1Adapter } from './D1Adapter';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type { FieldInfo } from '@shared/types/query.types';

function jsonResponse(body: unknown) {
  return { ok: true, status: 200, json: async () => body } as Response;
}

const CONFIG: ConnectionConfig = {
  id: 'conn-1',
  name: 'Test D1',
  dialect: 'd1',
  host: '',
  port: 0,
  user: '',
  accountId: '0123456789abcdef0123456789abcdef',
  databaseId: '11111111-2222-3333-4444-555555555555',
  apiToken: 'token-789'
};

function field(name: string): FieldInfo {
  return { name, type: 'INTEGER', nullable: true, orgName: name, orgTable: 'items' };
}

describe('D1Adapter.buildEditabilityContext', () => {
  it('marks generated columns read-only and generated, so a new row leaves them out', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ success: true, result: { name: 'my-db' }, errors: [], messages: [] })
    );
    const adapter = new D1Adapter();
    await adapter.connect(CONFIG, '');

    const xinfo = [
      { name: 'id', type: 'INTEGER', pk: 1, hidden: 0, dflt_value: null },
      { name: 'num', type: 'INTEGER', pk: 0, hidden: 0, dflt_value: null },
      { name: 'double_num', type: 'INTEGER', pk: 0, hidden: 3, dflt_value: null }
    ];
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        result: [{ success: true, results: xinfo, meta: {} }],
        errors: [],
        messages: []
      })
    );
    const fields = [field('id'), field('num'), field('double_num')];
    await adapter.buildEditabilityContext(fields, 'my-db');

    expect(fields.map(f => f.isEditable)).toEqual([true, true, false]);
    expect(fields.filter(f => f.isGenerated).map(f => f.name)).toEqual(['double_num']);
    vi.unstubAllGlobals();
  });
});
