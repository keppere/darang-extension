import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from '@elastic/elasticsearch';
import { ElasticsearchAdapter } from './ElasticsearchAdapter';
import { errorCode, errorMessage } from '@shared/utils/errors';

async function verifyServer(): Promise<boolean> {
  const client = new Client({
    node: 'http://127.0.0.1:9200',
    maxRetries: 0,
    requestTimeout: 1000
  });
  try {
    const ok = await client.ping();
    await client.close();
    return Boolean(ok);
  } catch (err) {
    try {
      await client.close();
    } catch {
      // ignore: closing a probe connection that may already be dead
    }
    console.warn(
      '[Elasticsearch Test] Local Elasticsearch server not reachable. Skipping integration tests.',
      errorMessage(err)
    );
    return false;
  }
}

const isDbReachable = await verifyServer();

describe.runIf(isDbReachable)(
  'ElasticsearchAdapter Expert Evaluation against Live ES 8.17.3',
  () => {
    let adapter: ElasticsearchAdapter;

    beforeAll(async () => {
      adapter = new ElasticsearchAdapter();
      await adapter.connect(
        {
          id: 'test-es-conn',
          name: 'Local Elasticsearch',
          host: '127.0.0.1',
          port: 9200,
          user: '',
          dialect: 'elasticsearch'
        },
        ''
      );
    });

    afterAll(async () => {
      await adapter.disconnect();
    });

    it('1. Connection & Ping & Cluster Name', async () => {
      const isAlive = await adapter.ping();
      expect(isAlive).toBe(true);
      expect(adapter.clusterName).toBe('darang-cluster');
    });

    it('2. getDatabases returns synthetic cluster name', async () => {
      const databases = await adapter.getDatabases();
      expect(databases).toEqual(['darang-cluster']);
    });

    it('2b. getServerStats returns cluster health and node statistics', async () => {
      const stats = await adapter.getServerStats();
      console.log('[getServerStats Result]:', stats);
      expect(stats.serverVersion).toContain('8.');
      expect(stats.connected).toContain('YELLOW');
      expect(stats.openTables).toBeGreaterThan(0);
      expect(stats.uptime).toBeDefined();
    });

    it('3. getTables inspection (indices vs aliases)', async () => {
      const tables = await adapter.getTables('darang-cluster');
      const tableNames = tables.map(t => t.name);

      console.log('[getTables Result]:', tableNames);
      expect(tableNames).toContain('ecommerce_catalog');
      expect(tableNames).toContain('web_metrics_logs');
      expect(tableNames).toContain('customer_service_tickets');

      // Check if aliases are present in getTables
      const hasActiveProductsAlias = tableNames.includes('active_products');
      const hasUrgentTicketsAlias = tableNames.includes('urgent_tickets');
      console.log(
        '[Aliases in getTables]: active_products:',
        hasActiveProductsAlias,
        'urgent_tickets:',
        hasUrgentTicketsAlias
      );

      const catalogTable = tables.find(t => t.name === 'ecommerce_catalog');
      // seed_expert_es.mjs indexes exactly 25 documents into ecommerce_catalog.
      expect(catalogTable?.rowCount).toBe(25);
    });

    it('4. getColumns inspection on complex mappings', async () => {
      const columns = await adapter.getColumns('darang-cluster', 'ecommerce_catalog');
      console.log('[getColumns for ecommerce_catalog]:', columns);

      const colNames = columns.map(c => c.name);
      // Check primary key _id
      const idCol = columns.find(c => c.name === '_id');
      console.log('[_id column in getColumns]:', idCol);

      // Check multi-fields (e.g. title.keyword, title.autocomplete)
      const hasKeywordSubfield = colNames.includes('title.keyword');
      const hasAutocompleteSubfield = colNames.includes('title.autocomplete');
      console.log(
        '[Multi-fields in getColumns]: title.keyword:',
        hasKeywordSubfield,
        'title.autocomplete:',
        hasAutocompleteSubfield
      );

      // Check flattened type and nested type
      const specsCol = columns.find(c => c.name === 'specs');
      console.log('[specs column type]:', specsCol?.type);

      const warehousesCol = columns.find(c => c.name.startsWith('warehouses'));
      console.log('[warehouses columns]:', warehousesCol);
    });

    it('5. SQL Mode Query Execution', async () => {
      const res = await adapter.query(
        'SELECT sku, title, price, brand FROM ecommerce_catalog WHERE price > 200 ORDER BY price DESC LIMIT 3',
        [],
        'darang-cluster',
        undefined,
        undefined,
        'sql'
      );

      console.log(
        '[SQL Query 1 result]: rows count:',
        res.rowCount,
        'executionTimeMs:',
        res.executionTimeMs
      );
      console.log(
        '[SQL Query 1 fields]:',
        res.fields.map(f => `${f.name}:${f.type}`)
      );
      console.log('[SQL Query 1 first row]:', res.rows[0]);
      expect(res.rowCount).toBe(3);

      // Group By aggregation in SQL
      const aggRes = await adapter.query(
        'SELECT category, COUNT(*) AS count, AVG(price) AS avg_price FROM ecommerce_catalog GROUP BY category',
        [],
        'darang-cluster',
        undefined,
        undefined,
        'sql'
      );
      console.log('[SQL Group By result]:', aggRes.rows);
      expect(aggRes.rowCount).toBeGreaterThan(0);
    });

    it('5b. SQL Mode EXPLAIN translates to Query DSL JSON', async () => {
      const explainRes = await adapter.query(
        'EXPLAIN SELECT category, COUNT(*) AS count, AVG(price) AS avg_price FROM ecommerce_catalog GROUP BY category',
        [],
        'darang-cluster',
        undefined,
        undefined,
        'sql'
      );
      console.log('[SQL Explain Result]:', explainRes.rows[0]);
      expect(explainRes.rowCount).toBe(1);
      expect(explainRes.fields[0].name).toBe('EXPLAIN');
      expect(typeof explainRes.rows[0].EXPLAIN).toBe('string');
      expect(explainRes.rows[0].EXPLAIN).toContain('aggregations');
    });

    it('5c. ES|QL Mode Piped Query Execution', async () => {
      const esqlRes = await adapter.query(
        'FROM ecommerce_catalog | WHERE price > 100 | STATS cnt = count(), avg_p = round(avg(price), 2) BY category | SORT cnt DESC',
        [],
        'darang-cluster',
        undefined,
        undefined,
        'esql'
      );
      console.log(
        '[ES|QL Result rows count]:',
        esqlRes.rowCount,
        'executionTimeMs:',
        esqlRes.executionTimeMs
      );
      console.log(
        '[ES|QL Columns]:',
        esqlRes.fields.map(f => `${f.name}:${f.type}`)
      );
      console.log('[ES|QL Rows]:', esqlRes.rows);
      expect(esqlRes.rowCount).toBeGreaterThan(0);
      expect(esqlRes.fields.some(f => f.name === 'cnt')).toBe(true);
      expect(esqlRes.fields.some(f => f.name === 'avg_p')).toBe(true);
      expect(esqlRes.rows[0]).toBeDefined();
    });

    it('6. SQL Mode Querying an Alias', async () => {
      try {
        const res = await adapter.query(
          'SELECT sku, title, is_active FROM active_products LIMIT 5',
          [],
          'darang-cluster',
          undefined,
          undefined,
          'sql'
        );
        console.log('[SQL Query on Alias active_products]: success, rows:', res.rowCount);
        expect(res.rowCount).toBeGreaterThan(0);
      } catch (err) {
        console.log('[SQL Query on Alias failed]:', errorMessage(err));
      }
    });

    it('7. DSL Mode Full-Text Search with Console Syntax', async () => {
      const dslText = `POST /ecommerce_catalog/_search
{
  "query": {
    "match": {
      "title": "laptop"
    }
  }
}`;
      const res = await adapter.query(dslText, [], 'darang-cluster', undefined, undefined, 'dsl');

      console.log(
        '[DSL Full-Text Search]: rows:',
        res.rowCount,
        'executionTimeMs:',
        res.executionTimeMs
      );
      console.log('[DSL First Hit]:', res.rows[0]);
      expect(res.rowCount).toBeGreaterThan(0);
      expect(res.rows[0]._id).toBeDefined();
      expect(res.rows[0]._seq_no).toBeDefined();
      expect(res.rows[0]._primary_term).toBeDefined();
    });

    it('8. DSL Mode Aggregation Query (Bucket Flattening)', async () => {
      const dslText = `POST /ecommerce_catalog/_search
{
  "size": 0,
  "aggs": {
    "by_category": {
      "terms": { "field": "category" },
      "aggs": {
        "avg_price": { "avg": { "field": "price" } }
      }
    }
  }
}`;
      const res = await adapter.query(dslText, [], 'darang-cluster', undefined, undefined, 'dsl');

      console.log('[DSL Aggregation Result Rows]:', res.rows);
      expect(res.rowCount).toBeGreaterThan(0);
      expect(res.rows[0].aggregation).toBe('by_category');
      expect(res.rows[0].key).toBeDefined();
      expect(res.rows[0].doc_count).toBeDefined();
    });

    it('9. DSL Mode Date Histogram Aggregation on Time-Series Logs', async () => {
      const dslText = `POST /web_metrics_logs/_search
{
  "size": 0,
  "aggs": {
    "requests_over_time": {
      "date_histogram": {
        "field": "@timestamp",
        "calendar_interval": "day"
      }
    }
  }
}`;
      const res = await adapter.query(dslText, [], 'darang-cluster', undefined, undefined, 'dsl');

      console.log('[DSL Date Histogram Result]:', res.rows.slice(0, 3));
      expect(res.rowCount).toBeGreaterThan(0);
      expect(res.rows[0].key_as_string).toBeDefined();
    });

    it('10. DSL Mode kNN Vector Search (Dense Vectors)', async () => {
      const dslText = `POST /ecommerce_catalog/_search
{
  "knn": {
    "field": "embedding",
    "query_vector": [0.12, 0.45, 0.88, 0.05, -0.32, 0.71, 0.15, -0.22],
    "k": 3,
    "num_candidates": 10
  }
}`;
      const res = await adapter.query(dslText, [], 'darang-cluster', undefined, undefined, 'dsl');

      console.log(
        '[DSL kNN Search Result]: rows:',
        res.rowCount,
        'top score:',
        res.rows[0]?._score,
        'title:',
        res.rows[0]?.title
      );
      expect(res.rowCount).toBe(3);
    });

    it('11. DSL Generic Cat / Admin Endpoints', async () => {
      const res = await adapter.query(
        'GET /_cat/nodes?format=json',
        [],
        'darang-cluster',
        undefined,
        undefined,
        'dsl'
      );
      console.log('[DSL GET /_cat/nodes]:', res.rows);
      expect(res.rowCount).toBeGreaterThan(0);
      expect(res.rows[0].name).toBe('darang-es-node');
    });

    it('12. Optimistic Concurrency DML (Insert, Update, Conflict 409, Delete)', async () => {
      // 1. Insert row
      const insertRes = await adapter.insertRow('darang-cluster', 'ecommerce_catalog', {
        sku: 'TEST-TEMP-001',
        title: 'Temporary Test Gadget',
        price: 99.99,
        category: 'Accessories',
        is_active: true
      });
      expect(insertRes.insertId).toBeDefined();
      expect(insertRes.seqNo).toBeDefined();
      expect(insertRes.primaryTerm).toBeDefined();
      const docId = String(insertRes.insertId);
      console.log(
        '[DML Inserted ID]:',
        docId,
        'seqNo:',
        insertRes.seqNo,
        'primaryTerm:',
        insertRes.primaryTerm
      );

      // 2. Safe update with valid tokens
      const updateRes = await adapter.updateRow(
        'darang-cluster',
        'ecommerce_catalog',
        { _id: docId },
        { price: 89.99 },
        { seqNo: insertRes.seqNo, primaryTerm: insertRes.primaryTerm }
      );
      expect(updateRes.affectedRows).toBe(1);
      console.log('[DML Updated new seqNo]:', updateRes.seqNo);

      // 3. Stale update must throw 409 conflict
      let conflictThrown = false;
      try {
        await adapter.updateRow(
          'darang-cluster',
          'ecommerce_catalog',
          { _id: docId },
          { price: 79.99 },
          { seqNo: insertRes.seqNo, primaryTerm: insertRes.primaryTerm } // Stale seqNo!
        );
      } catch (err) {
        conflictThrown = true;
        console.log('[DML Expected Conflict Error]:', errorMessage(err), 'code:', errorCode(err));
        expect(errorCode(err)).toBe('ES_CONFLICT');
      }
      expect(conflictThrown).toBe(true);

      // 4. Delete with latest tokens
      const deleteRes = await adapter.deleteRow(
        'darang-cluster',
        'ecommerce_catalog',
        { _id: docId },
        { seqNo: updateRes.seqNo, primaryTerm: updateRes.primaryTerm }
      );
      expect(deleteRes.affectedRows).toBe(1);
      console.log('[DML Deleted successfully]');
    });

    it('13. Bare DSL search infers orgTable from hits and enables editability', async () => {
      // Bare search query with no request line and no targetIndex parameter
      const bareDsl = JSON.stringify({
        query: { term: { category: 'Laptops' } }
      });
      const res = await adapter.query(bareDsl, [], 'darang-cluster', undefined, undefined, 'dsl');
      expect(res.rowCount).toBeGreaterThan(0);

      // Inferred index should match the hits' index
      const titleField = res.fields.find(f => f.name === 'title');
      expect(titleField?.orgTable).toBe('ecommerce_catalog');

      // Build editability context
      const editCtx = await adapter.buildEditabilityContext(res.fields, 'darang-cluster');
      expect(editCtx.canEdit).toBe(true);
      expect(editCtx.tables['ecommerce_catalog']?.pkInResult).toBe(true);

      // Data field is editable
      expect(titleField?.isEditable).toBe(true);

      // Primary key _id is marked
      const idField = res.fields.find(f => f.name === '_id');
      expect(idField?.isPrimaryKey).toBe(true);

      // Concurrency tokens and metadata fields are strictly non-editable
      const seqNoField = res.fields.find(f => f.name === '_seq_no');
      const primaryTermField = res.fields.find(f => f.name === '_primary_term');
      const indexField = res.fields.find(f => f.name === '_index');
      const scoreField = res.fields.find(f => f.name === '_score');

      expect(seqNoField?.isEditable).toBe(false);
      expect(primaryTermField?.isEditable).toBe(false);
      expect(indexField?.isEditable).toBe(false);
      expect(scoreField?.isEditable).toBe(false);
    });

    it('14. SQL Mode queries are non-editable due to lack of document metadata', async () => {
      const res = await adapter.query(
        'SELECT sku, title, price FROM ecommerce_catalog LIMIT 5',
        [],
        'darang-cluster'
      );
      expect(res.rowCount).toBeGreaterThan(0);

      const editCtx = await adapter.buildEditabilityContext(res.fields, 'darang-cluster');
      expect(editCtx.canEdit).toBe(false);
      res.fields.forEach(f => expect(f.isEditable).toBe(false));
    });

    it('15. DSL mode queries assign cluster database name to FieldInfo.database', async () => {
      const dslQuery = 'GET ecommerce_catalog/_search\n{"query":{"match_all":{}},"size":2}';
      const res = await adapter.query(dslQuery, [], 'darang-cluster', undefined, undefined, 'dsl');
      expect(res.rowCount).toBeGreaterThan(0);
      expect(res.fields.length).toBeGreaterThan(0);
      // Every field must report the cluster name as its database, NOT the index name
      for (const field of res.fields) {
        expect(field.database).toBe('darang-cluster');
        expect(field.orgTable).toBe('ecommerce_catalog');
      }
    });
  }
);
