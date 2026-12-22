// ──────────────────────────────────────────────
// keywords/dsl.ts — Query DSL endpoints, methods, and
// JSON query / aggregation clauses catalog.
// ──────────────────────────────────────────────

export interface DslEndpointDef {
  path: string;
  doc: string;
  methods: ('GET' | 'POST' | 'PUT' | 'DELETE' | 'HEAD')[];
}

export interface DslClauseDef {
  name: string;
  detail: string;
  doc: string;
  snippet: string;
}

export const DSL_HTTP_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'HEAD'] as const;

export const DSL_CLUSTER_ENDPOINTS: DslEndpointDef[] = [
  {
    path: '_cluster/health',
    doc: 'Returns the health status of the cluster (green, yellow, red), shard counts, and status.',
    methods: ['GET']
  },
  {
    path: '_cluster/state',
    doc: 'Comprehensive cluster metadata, routing table, nodes, and index mappings.',
    methods: ['GET']
  },
  {
    path: '_cluster/settings',
    doc: 'View or update cluster-wide persistent and transient configuration settings.',
    methods: ['GET', 'PUT']
  },
  {
    path: '_cluster/stats',
    doc: 'Cluster resource usage statistics, memory, CPU, filesystem, and shard allocation.',
    methods: ['GET']
  },
  {
    path: '_cat/indices?v',
    doc: 'List all indices in tabular format with doc count, shard counts, health, and storage size.',
    methods: ['GET']
  },
  {
    path: '_cat/aliases?v',
    doc: 'List all index aliases with their target indices, routing, and filters.',
    methods: ['GET']
  },
  {
    path: '_cat/nodes?v',
    doc: 'List cluster nodes with IP, heap usage, RAM, CPU, load, and node roles.',
    methods: ['GET']
  },
  {
    path: '_cat/shards?v',
    doc: 'List all index shards with their primary/replica status and node placement.',
    methods: ['GET']
  },
  {
    path: '_cat/health?v',
    doc: 'Concise cluster health overview in tabular text format.',
    methods: ['GET']
  },
  {
    path: '_cat/count?v',
    doc: 'Quick document count across all indices or cluster.',
    methods: ['GET']
  },
  {
    path: '_cat/allocation?v',
    doc: 'Shard allocation per node and remaining disk capacity.',
    methods: ['GET']
  },
  {
    path: '_nodes',
    doc: 'Detailed cluster node configurations and system information.',
    methods: ['GET']
  },
  {
    path: '_nodes/stats',
    doc: 'Real-time node performance metrics (JVM heap, indexing throughput, cache size).',
    methods: ['GET']
  }
];

export const DSL_INDEX_ENDPOINTS: DslEndpointDef[] = [
  {
    path: '_search',
    doc: 'Execute a search query using the Query DSL and retrieve matching document hits.',
    methods: ['GET', 'POST']
  },
  {
    path: '_count',
    doc: 'Execute a query and get the count of matching documents without returning hits.',
    methods: ['GET', 'POST']
  },
  {
    path: '_doc',
    doc: 'Index, retrieve, update, or delete an individual document by ID.',
    methods: ['GET', 'POST', 'PUT', 'DELETE']
  },
  {
    path: '_mapping',
    doc: 'Inspect or update field definitions, data types, and mapping properties for this index.',
    methods: ['GET', 'PUT']
  },
  {
    path: '_settings',
    doc: 'Inspect or update index-level settings (number_of_replicas, refresh_interval, analysis).',
    methods: ['GET', 'PUT']
  },
  {
    path: '_stats',
    doc: 'Index-level statistics including doc count, store size, search rate, and merge metrics.',
    methods: ['GET']
  },
  {
    path: '_refresh',
    doc: 'Explicitly refresh the index to make recent insert/update operations visible to search.',
    methods: ['POST']
  },
  {
    path: '_flush',
    doc: 'Flush index memory buffers to Lucene disk storage and commit transaction log.',
    methods: ['POST']
  },
  {
    path: '_forcemerge',
    doc: 'Force merge index segments into fewer segments to optimize search performance.',
    methods: ['POST']
  },
  {
    path: '_aliases',
    doc: 'Add, remove, or modify aliases targeting this index.',
    methods: ['GET', 'POST']
  },
  {
    path: '_alias',
    doc: 'Inspect alias configurations and routing for this index.',
    methods: ['GET']
  },
  {
    path: '_analyze',
    doc: 'Analyze text through the index analyzer, tokenizer, and token filters.',
    methods: ['GET', 'POST']
  },
  {
    path: '_explain',
    doc: 'Computes a score explanation and debug breakdown for a specific document and query.',
    methods: ['GET', 'POST']
  }
];

export const DSL_TOP_LEVEL_CLAUSES: DslClauseDef[] = [
  {
    name: 'query',
    detail: 'Search query definition',
    doc: 'Defines the search criteria using the Query DSL (match, term, bool, range, etc.).',
    snippet: '"query": {\n\t$0\n}'
  },
  {
    name: 'aggs',
    detail: 'Aggregations definition',
    doc: 'Defines analytical aggregations (terms, date_histogram, avg, sum, stats) calculated over search results.',
    snippet:
      '"aggs": {\n\t"${1:agg_name}": {\n\t\t"${2:terms}": {\n\t\t\t"field": "${3:field}"\n\t\t}\n\t}\n}'
  },
  {
    name: 'aggregations',
    detail: 'Aggregations definition (alias of aggs)',
    doc: 'Alias of aggs. Defines analytical aggregations calculated over search results.',
    snippet:
      '"aggregations": {\n\t"${1:agg_name}": {\n\t\t"${2:terms}": {\n\t\t\t"field": "${3:field}"\n\t\t}\n\t}\n}'
  },
  {
    name: 'size',
    detail: 'Number of hits to return',
    doc: 'Maximum number of document hits to return (defaults to 10).',
    snippet: '"size": ${1:10}'
  },
  {
    name: 'from',
    detail: 'Starting offset for hits pagination',
    doc: 'The zero-based document offset to start returning hits from (defaults to 0).',
    snippet: '"from": ${1:0}'
  },
  {
    name: 'sort',
    detail: 'Sorting criteria for hits',
    doc: 'Sort returned hits by one or more fields in ascending or descending order.',
    snippet: '"sort": [\n\t{ "${1:field}": { "order": "${2:desc}" } }\n]'
  },
  {
    name: '_source',
    detail: 'Source field filtering',
    doc: 'Control which document fields from _source are included or excluded in the response.',
    snippet: '"_source": ["${1:field}"]'
  },
  {
    name: 'highlight',
    detail: 'Highlight search term matches',
    doc: 'Highlight matched search terms in one or more fields with HTML tags.',
    snippet: '"highlight": {\n\t"fields": {\n\t\t"${1:field}": {}\n\t}\n}'
  },
  {
    name: 'track_total_hits',
    detail: 'Track accurate total hits',
    doc: 'Set to true to calculate accurate total hits beyond the default 10,000 threshold.',
    snippet: '"track_total_hits": true'
  },
  {
    name: 'post_filter',
    detail: 'Filter applied after aggregations',
    doc: 'Applies filter criteria to document hits after aggregations have already been computed.',
    snippet: '"post_filter": {\n\t$0\n}'
  },
  {
    name: 'collapse',
    detail: 'Collapse search hits',
    doc: 'Collapses search hits by a specific field value to deduplicate results.',
    snippet: '"collapse": {\n\t"field": "${1:field}"\n}'
  },
  {
    name: 'suggest',
    detail: 'Search suggester',
    doc: 'Provides spellchecking, phrase completion, or auto-complete suggestions.',
    snippet: '"suggest": {\n\t$0\n}'
  }
];

export const DSL_QUERY_CLAUSES: DslClauseDef[] = [
  // ── Leaf queries ───────────────────────────────────────────────────────────
  {
    name: 'match',
    detail: 'Full-text match query',
    doc: 'Standard query for full-text search, including fuzzy matching and operator support.',
    snippet: '"match": {\n\t"${1:field}": "${2:query_string}"\n}'
  },
  {
    name: 'match_all',
    detail: 'Match all documents',
    doc: 'Matches every document in the index, giving each document a score of 1.0.',
    snippet: '"match_all": {}'
  },
  {
    name: 'match_none',
    detail: 'Match no documents',
    doc: 'Inverse of match_all; matches zero documents.',
    snippet: '"match_none": {}'
  },
  {
    name: 'term',
    detail: 'Exact value term query',
    doc: 'Returns documents that contain an exact term in an indexed field (keyword, numeric, boolean).',
    snippet: '"term": {\n\t"${1:field}": "${2:exact_value}"\n}'
  },
  {
    name: 'terms',
    detail: 'Exact multiple values query',
    doc: 'Returns documents that contain one or more exact terms in a specified field.',
    snippet: '"terms": {\n\t"${1:field}": ["${2:value1}", "${3:value2}"]\n}'
  },
  {
    name: 'range',
    detail: 'Range comparison query',
    doc: 'Matches documents containing terms within a specified range (gte, lte, gt, lt).',
    snippet: '"range": {\n\t"${1:field}": {\n\t\t"gte": ${2:0},\n\t\t"lte": ${3:100}\n\t}\n}'
  },
  {
    name: 'exists',
    detail: 'Field exists query',
    doc: 'Returns documents that contain at least one indexed, non-null value for a field.',
    snippet: '"exists": {\n\t"field": "${1:field}"\n}'
  },
  {
    name: 'prefix',
    detail: 'Prefix query',
    doc: 'Matches documents that contain terms starting with a specific character prefix.',
    snippet: '"prefix": {\n\t"${1:field}": "${2:prefix_text}"\n}'
  },
  {
    name: 'wildcard',
    detail: 'Wildcard query',
    doc: 'Matches documents containing terms matching a wildcard expression (* for multiple characters, ? for single).',
    snippet: '"wildcard": {\n\t"${1:field}": "${2:pattern*}"\n}'
  },
  {
    name: 'fuzzy',
    detail: 'Fuzzy query',
    doc: 'Returns documents containing terms similar to the search term within Levenshtein edit distance.',
    snippet:
      '"fuzzy": {\n\t"${1:field}": {\n\t\t"value": "${2:text}",\n\t\t"fuzziness": "AUTO"\n\t}\n}'
  },
  {
    name: 'regexp',
    detail: 'Regular expression query',
    doc: 'Matches documents containing terms matching a regular expression pattern.',
    snippet: '"regexp": {\n\t"${1:field}": "${2:regex}"\n}'
  },
  {
    name: 'match_phrase',
    detail: 'Exact phrase query',
    doc: 'Matches documents containing the exact phrase in the given word order.',
    snippet: '"match_phrase": {\n\t"${1:field}": "${2:phrase}"\n}'
  },
  {
    name: 'match_phrase_prefix',
    detail: 'Phrase prefix query',
    doc: 'Similar to match_phrase, but allows prefix matching on the last word.',
    snippet: '"match_phrase_prefix": {\n\t"${1:field}": "${2:prefix}"\n}'
  },
  {
    name: 'multi_match',
    detail: 'Multi-field search query',
    doc: 'Executes a search query across multiple fields (e.g. title, description).',
    snippet:
      '"multi_match": {\n\t"query": "${1:query}",\n\t"fields": ["${2:field1}", "${3:field2}"]\n}'
  },
  {
    name: 'ids',
    detail: 'Document ID lookup',
    doc: 'Filters documents by their _id field values.',
    snippet: '"ids": {\n\t"values": ["${1:id}"]\n}'
  },

  // ── Compound queries ───────────────────────────────────────────────────────
  {
    name: 'bool',
    detail: 'Boolean compound query',
    doc: 'Matches documents matching boolean combinations of other queries (must, should, must_not, filter).',
    snippet: '"bool": {\n\t"must": [\n\t\t$0\n\t]\n}'
  },
  {
    name: 'must',
    detail: 'Must clause (AND + scoring)',
    doc: 'Clauses that MUST match and contribute to the document relevance score.',
    snippet: '"must": [\n\t$0\n]'
  },
  {
    name: 'should',
    detail: 'Should clause (OR)',
    doc: 'Clauses that SHOULD match; matching documents receive higher relevance scores.',
    snippet: '"should": [\n\t$0\n]'
  },
  {
    name: 'must_not',
    detail: 'Must not clause (NOT)',
    doc: 'Clauses that MUST NOT match. Executed in filter context without scoring.',
    snippet: '"must_not": [\n\t$0\n]'
  },
  {
    name: 'filter',
    detail: 'Filter clause (AND, cached, no scoring)',
    doc: 'Clauses that MUST match, executed in filter context with automatic caching and zero scoring cost.',
    snippet: '"filter": [\n\t$0\n]'
  },
  {
    name: 'nested',
    detail: 'Nested object query',
    doc: 'Searches nested documents independently as separate hidden documents.',
    snippet: '"nested": {\n\t"path": "${1:path}",\n\t"query": {\n\t\t$0\n\t}\n}'
  }
];

export const DSL_AGGREGATION_TYPES: DslClauseDef[] = [
  {
    name: 'terms',
    detail: 'Terms bucket aggregation',
    doc: 'Multi-bucket value source aggregation where buckets are dynamically built for each unique term.',
    snippet: '"terms": {\n\t"field": "${1:field}",\n\t"size": ${2:10}\n}'
  },
  {
    name: 'date_histogram',
    detail: 'Date histogram aggregation',
    doc: 'Multi-bucket aggregation grouping values into date intervals (1d, 1w, 1M, 1y).',
    snippet: '"date_histogram": {\n\t"field": "${1:field}",\n\t"calendar_interval": "${2:1d}"\n}'
  },
  {
    name: 'histogram',
    detail: 'Numeric histogram aggregation',
    doc: 'Multi-bucket aggregation grouping numeric values into fixed-size numeric intervals.',
    snippet: '"histogram": {\n\t"field": "${1:field}",\n\t"interval": ${2:10}\n}'
  },
  {
    name: 'avg',
    detail: 'Average metric aggregation',
    doc: 'Single-value metrics aggregation that computes the average of numeric values extracted from documents.',
    snippet: '"avg": {\n\t"field": "${1:field}"\n}'
  },
  {
    name: 'sum',
    detail: 'Sum metric aggregation',
    doc: 'Single-value metrics aggregation that calculates the sum of numeric values.',
    snippet: '"sum": {\n\t"field": "${1:field}"\n}'
  },
  {
    name: 'min',
    detail: 'Min metric aggregation',
    doc: 'Single-value metrics aggregation that tracks the minimum numeric value.',
    snippet: '"min": {\n\t"field": "${1:field}"\n}'
  },
  {
    name: 'max',
    detail: 'Max metric aggregation',
    doc: 'Single-value metrics aggregation that tracks the maximum numeric value.',
    snippet: '"max": {\n\t"field": "${1:field}"\n}'
  },
  {
    name: 'stats',
    detail: 'Stats metric aggregation',
    doc: 'Multi-value metrics aggregation computing min, max, sum, count, and avg in a single pass.',
    snippet: '"stats": {\n\t"field": "${1:field}"\n}'
  },
  {
    name: 'cardinality',
    detail: 'Distinct count aggregation',
    doc: 'Single-value metrics aggregation that calculates approximate count of distinct values using HyperLogLog++.',
    snippet: '"cardinality": {\n\t"field": "${1:field}"\n}'
  },
  {
    name: 'composite',
    detail: 'Composite multi-bucket pagination aggregation',
    doc: 'Multi-bucket aggregation that creates composite buckets across multiple dimensions with pagination.',
    snippet:
      '"composite": {\n\t"sources": [\n\t\t{ "${1:source_name}": { "terms": { "field": "${2:field}" } } }\n\t]\n}'
  },
  {
    name: 'filters',
    detail: 'Filters bucket aggregation',
    doc: 'Multi-bucket aggregation where each bucket contains documents matching a specific query filter.',
    snippet: '"filters": {\n\t"filters": {\n\t\t$0\n\t}\n}'
  }
];
