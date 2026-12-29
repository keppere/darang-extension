import { describe, expect, it } from 'vitest';
import { getDslDestructiveConfirmText } from './dslConfirm';

describe('getDslDestructiveConfirmText', () => {
  it('returns confirmation text for destructive DELETE requests', () => {
    const copy = getDslDestructiveConfirmText('DELETE /my-index');
    expect(copy).toEqual({
      title: 'Run Destructive Request?',
      productionTitle: 'Destructive Request on Production',
      scope: 'This request is a DELETE to /my-index.',
      body: 'It can permanently delete an index, delete, change or replace documents, or change the settings of an index or the cluster.'
    });
  });

  it('returns null for non-destructive read or write requests', () => {
    expect(getDslDestructiveConfirmText('GET /my-index/_search\n{}')).toBeNull();
    expect(getDslDestructiveConfirmText('POST /my-index/_doc\n{}')).toBeNull();
  });
});
