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

  it('says of the settings of an index only what is true: they can be put back', () => {
    const copy = getDslDestructiveConfirmText(
      'PUT reviews-*/_settings\n{ "index": { "number_of_replicas": 0 } }'
    );
    expect(copy).toEqual({
      title: 'Change Index Settings?',
      productionTitle: 'Index Settings on Production',
      scope: 'This request is a PUT to /reviews-*/_settings.',
      body: 'It changes the settings of every index it names. The old values can be set again.',
      changesNothing: true
    });
  });

  it.each([
    'PUT logs/_settings\n{ "number_of_replicas": 0 }',
    'PUT logs/_settings\n{ "index.refresh_interval": "30s" }',
    'PUT logs/_settings\n{ "settings": { "index": { "max_result_window": 20000 } } }'
  ])('knows the setting in %j, however it is written', text => {
    expect(getDslDestructiveConfirmText(text)?.changesNothing).toBe(true);
  });

  it.each([
    'PUT logs/_settings\n{ "index.lifecycle.name": "delete-after-a-day" }',
    'PUT logs/_settings\n{ "index.lifecy\\u0063le.name": "delete-after-a-day" }',
    'PUT logs/_settings\n{ "index": { "number_of_replicas": 0, "default_pipeline": "drop" } }',
    'PUT logs/_settings\n{}',
    'PUT logs/_settings\n{ broken',
    'PUT ../_settings\n{ "number_of_replicas": 0 }',
    'PUT logs/_settings/x\n{ "number_of_replicas": 0 }',
    'PUT _cluster/settings\n{ "persistent": {} }',
    'POST logs/_close'
  ])('does not promise that for %j', text => {
    const copy = getDslDestructiveConfirmText(text);
    expect(copy?.body).toContain('permanently delete');
    expect(copy?.changesNothing).toBeUndefined();
  });
});
