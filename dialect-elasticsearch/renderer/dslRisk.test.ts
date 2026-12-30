import { describe, expect, it } from 'vitest';
import { assessDslRisk, changesIndexList } from './dslRisk';

const riskOf = (text: string) => assessDslRisk(text).risk;

describe('assessDslRisk', () => {
  it.each([
    'DELETE idx',
    'delete /idx',
    'DELETE *',
    'DELETE /*',
    'DELETE _all',
    'DELETE idx/_doc/1',
    'DELETE idx # really',
    'POST idx/_delete_by_query',
    // ES-22
    'POST idx/_delete_by_query/?conflicts=proceed',
    'POST idx/_close/?x',
    'PUT _cluster/settings/?flat_settings',
    // ES-23
    'POST idx/_update_by_query?conflicts=proceed',
    'POST _all/_update_by_query',
    'POST _reindex\n{"source":{"index":"a"},"dest":{"index":"b"}}',
    'POST _bulk\n{"delete":{"_id":"1"}}',
    'POST _aliases\n{"actions":[{"add":{"index":"a","alias":"x"}},{"remove_index":{"index":"b"}}]}',
    'POST _aliases\n{"actions":[{"remove\\u005findex":{"index":"b"}}]}',
    'POST _aliases/\n{"actions":[ // one\n{"remove_index":{"index":"b"}}]}',
    'POST _aliases\nnot json',
    'PUT idx/_settings\n{"index.blocks.write":true}',
    'PUT _settings\n{}',
    'PUT idx/_block/write',
    'PUT idx/_doc/1\n{}',
    'POST idx/_doc/1/?refresh=true\n{}',
    'PUT idx/_doc/a%2Fb\n{}',
    'PUT idx/type/1\n{}',
    'post IDX/_DELETE_BY_QUERY',
    'POST idx/%5Fdelete_by_query',
    'POST idx/_delete%5Fby%5fquery',
    'POST x/../idx/_open',
    'POST idx/%zz',
    'POST _cluster/reroute',
    'POST _snapshot/r/s/_restore',
    'POST _features/_reset',
    'PUT _ilm/policy/p\n{}'
  ])('asks before %j', text => {
    expect(riskOf(text)).toBe('destructive');
  });

  it.each([
    'GET idx/_search',
    'POST idx*/_search?q=a',
    'POST _search/\n{}',
    '{"query":{"match_all":{}}}',
    '# DELETE idx\nGET idx/_search'
  ])('calls %j a read', text => {
    expect(riskOf(text)).toBe('read');
  });

  it.each([
    'GET idx/_settings',
    'GET _cluster/settings',
    'GET _ilm/policy',
    'HEAD idx',
    'GET _cat/indices?v',
    'GET idx/_doc/1',
    'POST idx/_count',
    'POST _msearch\n{}\n{}',
    'POST _cluster/allocation/explain',
    'PUT idx',
    'POST idx/_doc\n{}',
    'POST idx/_doc/\n{}',
    'PUT idx/_create/1\n{}',
    'PUT idx/_doc/1?op_type=create\n{}',
    'POST idx/_update/1\n{}',
    'POST _aliases\n{"actions":[{"add":{"index":"a","alias":"x"}}]}',
    'PUT idx/_alias/x',
    'POST idx/_refresh',
    'POST idx/_forcemerge?max_num_segments=1',
    'PUT _index_template/x\n{}'
  ])('does not ask before %j', text => {
    expect(riskOf(text)).toBe('write');
  });

  it('names the method and the path that are sent', () => {
    expect(assessDslRisk('# x\npost /idx/_close/?a=b')).toEqual({
      risk: 'destructive',
      method: 'POST',
      path: 'idx/_close'
    });
  });
});

describe('changesIndexList (ES-29)', () => {
  it.each([
    'PUT idx',
    'PUT /idx/?wait_for_active_shards=1\n{}',
    'DELETE idx',
    'DELETE a,b*',
    'POST _aliases\n{}',
    'DELETE idx/_alias/x',
    'POST _reindex\n{}',
    'POST a/_clone/b',
    'PUT _data_stream/x'
  ])('%j does', text => {
    expect(changesIndexList(text)).toBe(true);
  });

  it.each([
    'GET idx',
    'HEAD idx',
    'GET _aliases',
    '{"size":1}',
    'POST idx/_doc\n{}',
    'PUT idx/_mapping\n{}',
    'SELECT 1'
  ])('%j does not', text => {
    expect(changesIndexList(text)).toBe(false);
  });

  it('sees an index that the first document made', () => {
    const text = 'POST idx/_doc\n{}';
    expect(changesIndexList(text, [{ result: 'created', _seq_no: 0 }])).toBe(true);
    expect(changesIndexList(text, [{ result: 'created', _seq_no: 7 }])).toBe(false);
  });
});
