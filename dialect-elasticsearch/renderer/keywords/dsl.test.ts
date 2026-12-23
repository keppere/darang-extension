import { describe, it, expect } from 'vitest';
import {
  DSL_HTTP_METHODS,
  DSL_CLUSTER_ENDPOINTS,
  DSL_INDEX_ENDPOINTS,
  DSL_TOP_LEVEL_CLAUSES,
  DSL_QUERY_CLAUSES,
  DSL_AGGREGATION_TYPES
} from './dsl';

describe('DSL Keywords Catalog', () => {
  it('defines standard HTTP methods', () => {
    expect(DSL_HTTP_METHODS).toEqual(['GET', 'POST', 'PUT', 'DELETE', 'HEAD']);
  });

  it('contains essential cluster and cat endpoints', () => {
    const paths = DSL_CLUSTER_ENDPOINTS.map(e => e.path);
    expect(paths).toContain('_cluster/health');
    expect(paths).toContain('_cluster/state');
    expect(paths).toContain('_cat/indices?v');
    expect(paths).toContain('_cat/nodes?v');
    expect(paths).toContain('_cat/shards?v');
  });

  it('contains essential index endpoints', () => {
    const paths = DSL_INDEX_ENDPOINTS.map(e => e.path);
    expect(paths).toContain('_search');
    expect(paths).toContain('_count');
    expect(paths).toContain('_doc');
    expect(paths).toContain('_mapping');
    expect(paths).toContain('_settings');
    expect(paths).toContain('_refresh');
  });

  it('contains top-level search clauses with valid snippets', () => {
    const names = DSL_TOP_LEVEL_CLAUSES.map(c => c.name);
    expect(names).toContain('query');
    expect(names).toContain('aggs');
    expect(names).toContain('size');
    expect(names).toContain('from');
    expect(names).toContain('sort');
    expect(names).toContain('_source');

    const queryClause = DSL_TOP_LEVEL_CLAUSES.find(c => c.name === 'query');
    expect(queryClause?.snippet).toContain('"query":');
  });

  it('contains leaf and compound query clauses', () => {
    const names = DSL_QUERY_CLAUSES.map(q => q.name);
    // Leaf
    expect(names).toContain('match');
    expect(names).toContain('term');
    expect(names).toContain('terms');
    expect(names).toContain('range');
    expect(names).toContain('exists');
    expect(names).toContain('wildcard');
    expect(names).toContain('multi_match');
    // Compound
    expect(names).toContain('bool');
    expect(names).toContain('must');
    expect(names).toContain('should');
    expect(names).toContain('filter');
    expect(names).toContain('nested');
  });

  it('contains common aggregation types', () => {
    const names = DSL_AGGREGATION_TYPES.map(a => a.name);
    expect(names).toContain('terms');
    expect(names).toContain('date_histogram');
    expect(names).toContain('histogram');
    expect(names).toContain('avg');
    expect(names).toContain('sum');
    expect(names).toContain('min');
    expect(names).toContain('max');
    expect(names).toContain('stats');
    expect(names).toContain('cardinality');
  });
});
