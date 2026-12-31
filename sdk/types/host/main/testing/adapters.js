// shared/extension-api/dialects/defaults/connection.ts
var defaultConnectionCapabilities = {
  connectionShape: "network",
  defaultPort: null,
  defaultUser: "",
  connectionStringProtocol: null,
  supportsRichSslConfig: false,
  supportsServerStats: false,
  supportsSshTunnel: false,
  nativeReadOnlyMode: "none",
  hasDatabases: false,
  defaultDatabasePlaceholder: "",
  credentials: () => ({ user: "none", passwordless: true }),
  addressing: () => "host",
  supportsConnectTimeout: false,
  optionsKey: null,
  fileOptionsKey: null,
  supportsNamedInstance: false,
  systemDatabases: [],
  systemSchemasPerDatabase: false,
  connectionStringSecureProtocol: null,
  connectionLabelSource: "database"
};

// shared/extension-api/dialects/defaults/export.ts
var defaultExportCapabilities = {
  maxBindParameters: 100,
  maxRowsPerInsert: null,
  ddlTargetDialects: ["ansi"],
  supportsDatabaseCreate: false,
  supportsDatabaseDrop: false,
  foreignKeyLoadGuard: null,
  sessionPreamble: null,
  maxInsertBytes: null,
  maxStatementBytes: null,
  supportsDefinerStrip: false,
  identityStrategy: "none",
  supportsSchemaExport: false,
  supportsBackup: false,
  supportsTabularImport: false
};

// shared/extension-api/dialects/defaults/introspectionLog.ts
var defaultIntrospectionLog = {
  introspectionLogSql(kind, { schema, table }) {
    const schemaFilter = schema ? `table_schema = '${schema}'` : "1 = 1";
    if (kind === "tables") {
      return `SELECT table_name FROM information_schema.tables WHERE ${schemaFilter};`;
    }
    if (kind === "columns") {
      return `SELECT column_name FROM information_schema.columns WHERE ${schemaFilter} AND table_name = '${table}';`;
    }
    return `-- indexes for ${table ?? ""}`;
  }
};

// shared/extension-api/dialects/defaults/queryExecution.ts
var defaultQueryExecution = {
  rowModel: "relational",
  queryModes: ["sql"],
  defaultQueryMode: "sql",
  queryPlan: { kind: "none" },
  rowRefetchAfterSave: false,
  resultDatabaseAlias: null,
  pinnedSessionTransactions: false
};

// shared/extension-api/dialects/defaults/schema.ts
var defaultSchemaCapabilities = {
  supportsSchemas: false,
  defaultSchemaName: null,
  isSystemSchema() {
    return false;
  },
  supportsRelations: false,
  compoundDmlDatabase: false,
  dmlFollowsColumnOrigin: false,
  supportsAttachedCatalogs: false,
  routineDdlViaAdapter: false,
  defaultRoutineLanguage: "",
  functionEditor: "standard",
  fixedDatabaseName: null,
  attachedDatabasesAreSchemas: false,
  managesOwnTables: false,
  supportsTriggerToggle: false,
  triggerNamesPerTable: false,
  entities: {
    tables: false,
    views: false,
    materializedViews: false,
    triggers: false,
    events: false,
    functions: false,
    procedures: false,
    sequences: false,
    enumTypes: false,
    compositeTypes: false,
    domains: false,
    roles: false,
    extensions: false
  }
};

// shared/extension-api/dialects/sqlSyntax.ts
var quoteDoubleQuoted = (name) => `"${name.replace(/"/g, '""')}"`;
var DB_NAME = String.raw`"((?:[^"]|"")+)"|\`((?:[^\`]|\`\`)+)\`|\[((?:[^\]]|\]\])+)\]|([^\s"\[\`\`;()]+)`;

// shared/extension-api/dialects/defaults/sqlSyntax.ts
var defaultSqlSyntaxCapabilities = {
  extraLineCommentPrefixes: [],
  blockCommentsNest: false,
  supportsDollarQuoting: false,
  supportsEscapeStrings: false,
  extraIdentifierQuotePairs: [],
  parameterStyle: "positional",
  editConflictCheck: null,
  supportsSqlFileExecution: false,
  batchSeparator: null,
  cursorStatementScanner: "generic",
  parameterForms: ["question", "colon-named"],
  arraySubscripts: false,
  supportsDelimiterDirective: false,
  compoundBlockKeywords: null,
  compoundStatementStarter: null,
  formatterLanguage: "sql",
  stripCliMetaCommands: (sql) => sql,
  preprocessLine: (line) => line,
  parseConnectMetaCommand: () => null,
  supportsUseDatabase: false,
  schemaIsDatabaseSynonym: false,
  unguardDatabaseDdl: (statement) => statement,
  alwaysAppendsDelimiter: false,
  rowLimitStyle: "limit-offset",
  supportsRowValueComparison: false,
  addForeignKeySyntax: "unsupported",
  executableComments: false,
  explainAnalyzeRunsDml: true,
  textIsOrderable: false,
  bitIsInteger: false,
  variableSigil: null,
  completionTriggerCharacters: [],
  valueEscape: {
    backslashEscapes: false,
    binaryLiteral: (hex) => `X'${hex}'`,
    booleanLiteral: (value) => value ? "TRUE" : "FALSE",
    unicodeStringPrefix: ""
  },
  timeGroupExpr: (column) => column,
  quoteIdentifier: quoteDoubleQuoted,
  buildExplainStatement: () => null
};

// shared/extension-api/dialects/defaults/tableEditor.ts
var typeGroups = [
  {
    group: "Numeric",
    types: ["SMALLINT", "INTEGER", "BIGINT", "NUMERIC", "DECIMAL", "REAL", "DOUBLE PRECISION"]
  },
  {
    group: "Character",
    types: ["CHAR", "CHARACTER", "VARCHAR", "CHARACTER VARYING", "CLOB"]
  },
  {
    group: "Date / Time",
    types: ["DATE", "TIME", "TIMESTAMP", "INTERVAL"]
  },
  {
    group: "Boolean",
    types: ["BOOLEAN"]
  },
  {
    group: "Binary",
    types: ["BLOB", "BIT", "BIT VARYING"]
  }
];
var defaultColumnTypeCatalog = {
  typeGroups,
  supportsLength: () => false,
  supportsUnsigned: () => false,
  supportsAutoIncrement: () => false,
  defaultLengths: {},
  validateLength: () => null
};
var defaultTableEditorCapabilities = {
  supported: false,
  columnTypes: defaultColumnTypeCatalog,
  tabs: {
    foreignKeys: false,
    checks: false,
    exclusions: false,
    partitions: false,
    rls: false
  },
  header: {
    engine: null,
    charset: null,
    rowFormat: null,
    partitionStrategy: null,
    autoIncrementStart: false,
    comment: false,
    withoutRowid: false,
    strict: false
  },
  column: {
    defaultNewColumnType: { type: "VARCHAR", length: "255" },
    defaultPrimaryKeyType: { type: "INTEGER" },
    dragReorder: false,
    unsigned: false,
    comment: false,
    settingsButton: false,
    collationPlaceholder: "",
    generatedColumnTypes: [],
    preserveCustomTypeCase: false,
    supportsArrays: false
  },
  index: {
    showTypeSelector: false,
    types: []
  },
  foreignKey: {
    actions: [],
    defaultAction: "NO ACTION",
    crossSchemaReferences: false
  },
  check: {
    showEnforcedToggle: false
  },
  versionGates: {
    checksSupported: () => false,
    generatedColumnsSupported: () => false,
    jsonTypeSupported: () => false,
    partitionsSupported: () => false,
    rlsSupported: () => false,
    brinIndexSupported: () => false
  }
};

// shared/extension-api/dialects/defaults/triggerEditor.ts
function buildPreviewSql(args) {
  const { triggerName, timing, event, table, body } = args;
  return `CREATE TRIGGER ${quoteDoubleQuoted(triggerName || "trigger_name")}
  ${timing} ${event}
  ON ${quoteDoubleQuoted(table || "table_name")}
  FOR EACH ROW
${body};`;
}
var defaultTriggerEditorCapabilities = {
  bodyModel: "inline-procedural",
  bodyTabLabel: "Trigger Body",
  bodyHelpText: "Trigger editing is not available for generic SQL.",
  defaultBodyTemplate: "",
  supportsOrdering: false,
  supportsBeforeTiming: true,
  extraTimingOptions: [],
  extraEventOptions: [],
  supportsLevel: false,
  supportsWhenCondition: false,
  supportsDefiner: false,
  metadataFields: [],
  buildPreviewSql
};

// shared/extension-api/dialects/defaults/viewEditor.ts
function buildPreviewSql2(args) {
  const { viewName, body } = args;
  return `CREATE VIEW ${quoteDoubleQuoted(viewName || "view_name")} AS
${body};`;
}
var defaultViewEditorCapabilities = {
  supportsAlgorithm: false,
  supportsSecurity: false,
  supportsCheckOption: false,
  buildPreviewSql: buildPreviewSql2
};

// shared/extension-api/dialects/defineDialectCore.ts
var DEFAULT_CAPS = {
  connection: defaultConnectionCapabilities,
  schema: defaultSchemaCapabilities,
  sqlSyntax: defaultSqlSyntaxCapabilities,
  tableEditor: defaultTableEditorCapabilities,
  triggerEditor: defaultTriggerEditorCapabilities,
  viewEditor: defaultViewEditorCapabilities,
  export: defaultExportCapabilities,
  queryExecution: defaultQueryExecution,
  introspectionLog: defaultIntrospectionLog
};
function isMergeable(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof RegExp) && !("kind" in value) && !("type" in value);
}
function mergeCapabilities(base, override) {
  if (override === void 0) return base;
  if (!isMergeable(base) || !isMergeable(override)) return override;
  const merged = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === void 0) continue;
    merged[key] = mergeCapabilities(base[key], value);
  }
  return merged;
}
function defineDialectCore(input) {
  const { caps } = input;
  return {
    ...input,
    caps: {
      connectionDefaults: caps.connectionDefaults,
      terminology: caps.terminology,
      connection: mergeCapabilities(DEFAULT_CAPS.connection, caps.connection),
      schema: mergeCapabilities(DEFAULT_CAPS.schema, caps.schema),
      sqlSyntax: mergeCapabilities(DEFAULT_CAPS.sqlSyntax, caps.sqlSyntax),
      tableEditor: mergeCapabilities(DEFAULT_CAPS.tableEditor, caps.tableEditor),
      triggerEditor: mergeCapabilities(DEFAULT_CAPS.triggerEditor, caps.triggerEditor),
      viewEditor: mergeCapabilities(DEFAULT_CAPS.viewEditor, caps.viewEditor),
      export: mergeCapabilities(DEFAULT_CAPS.export, caps.export),
      queryExecution: mergeCapabilities(DEFAULT_CAPS.queryExecution, caps.queryExecution),
      introspectionLog: mergeCapabilities(DEFAULT_CAPS.introspectionLog, caps.introspectionLog)
    }
  };
}

// shared/extension-api/dialects/terminology.ts
var defaultTerminology = {
  database: "Database",
  databasePlural: "Databases",
  table: "Table",
  tablePlural: "Tables",
  row: "Row",
  rowPlural: "Rows",
  column: "Column",
  columnPlural: "Columns",
  schema: "Schema",
  primaryKey: "Primary Key",
  view: "View",
  viewPlural: "Views",
  queryLanguage: "SQL",
  emptyTablesMessage: { empty: "No tables", noMatch: "No matching tables" },
  dropTableLabel: "Drop Table",
  createTableLabel: "New Table",
  editTableLabel: "Edit Table",
  addRowLabel: "Add New Row",
  duplicateRowLabel: "Duplicate Row",
  deleteRowLabel: "Delete Row",
  restoreRowLabel: "Restore Row",
  viewRowDetailsLabel: "View Row Details",
  readOnlyColumnLabel: "Read-only column",
  deleteTableConsequence: "Every row in it is deleted along with the table.",
  destructiveExamples: "dropping a table or running an unqualified UPDATE",
  tableReadOnlyInsertWarning: "Table is read-only \u2014 primary key not in result set",
  generatedStatementSeparator: "\n",
  previewActionLabel: "Preview SQL Queries",
  previewItemPlural: "Queries",
  copyStatementLabel: "Copy SQL",
  openInEditorLabel: "Open in query editor",
  rowCountUnit: "rows",
  gridAltViewLabel: "Table",
  serverLabel: (version) => version
};

// shared/extension-api/dialects/sqlValue.ts
function formatDateForSql(val) {
  const p = (n, width = 2) => String(n).padStart(width, "0");
  const base = `${val.getFullYear()}-${p(val.getMonth() + 1)}-${p(val.getDate())} ${p(val.getHours())}:${p(val.getMinutes())}:${p(val.getSeconds())}`;
  const ms = val.getMilliseconds();
  return ms > 0 ? `${base}.${p(ms, 3)}` : base;
}
var noInlineSql = () => null;
var plainDate = (val) => `'${formatDateForSql(val)}'`;
var notArray = () => false;
var plainKeyPlaceholder = () => null;
var GENERIC_SQL_VALUE_STRATEGY = {
  inlineSql: noInlineSql,
  verbatimLiteral: noInlineSql,
  dateLiteral: plainDate,
  isArrayColumnType: notArray,
  keyPlaceholder: plainKeyPlaceholder,
  qualifiesKeyColumns: false
};

// core/dialects/ansi/caps/connectionDefaults.ts
var ansiConnectionDefaults = {
  dialect: "ansi",
  fields: []
};

// core/dialects/ansi/caps/terminology.ts
var ansiTerminology = {
  ...defaultTerminology,
  serverLabel: (version) => version ? `SQL ${version}` : "SQL"
};

// core/dialects/ansi/ansiDialect.ts
var ANSI_DIALECT_ID = "ansi";
var ANSI_TYPE_KEYWORDS = [
  "INTEGER",
  "SMALLINT",
  "BIGINT",
  "NUMERIC",
  "DECIMAL",
  "REAL",
  "DOUBLE PRECISION",
  "FLOAT",
  "VARCHAR",
  "CHARACTER VARYING",
  "CHAR",
  "CHARACTER",
  "CLOB",
  "BLOB",
  "DATE",
  "TIME",
  "TIMESTAMP",
  "INTERVAL",
  "BOOLEAN",
  "BIT",
  "BIT VARYING"
];
var ANSI_DIALECT = defineDialectCore({
  manifest: {
    id: ANSI_DIALECT_ID,
    label: "SQL",
    version: "1.0.0",
    kind: "dialect"
  },
  id: ANSI_DIALECT_ID,
  caps: {
    connection: { connectionShape: "network" },
    connectionDefaults: ansiConnectionDefaults,
    export: { ddlTargetDialects: ["ansi"] },
    terminology: ansiTerminology,
    queryExecution: { rowModel: "relational" }
  },
  sqlValue: GENERIC_SQL_VALUE_STRATEGY,
  previewBuilders: (def) => `CREATE TABLE ${quoteDoubleQuoted(def.name || "table_name")} ();`,
  typeKeywords: ANSI_TYPE_KEYWORDS,
  isPrimaryIndex: (index) => Boolean(index.isPrimaryKey),
  settingsPage: {
    intro: "Fallback profile for generic ANSI SQL.",
    terms: ["ansi", "sql"]
  },
  order: { navigator: 999, picker: 999, settings: 999 }
});

// shared/extension-api/registry.ts
var allVersion = 0;
var allListeners = /* @__PURE__ */ new Set();
function createRegistry(name) {
  const entries = [];
  const byId = /* @__PURE__ */ new Map();
  let version = 0;
  const listeners = /* @__PURE__ */ new Set();
  let snapshot;
  const changed = () => {
    version++;
    allVersion++;
    snapshot = void 0;
    for (const listener of [...listeners]) listener();
    for (const listener of [...allListeners]) listener();
  };
  const disposeEntry = (entry) => {
    const idx = entries.indexOf(entry);
    if (idx === -1) return;
    entries.splice(idx, 1);
    byId.delete(entry.def.id);
    changed();
  };
  return {
    register(def) {
      if (byId.has(def.id)) throw new Error(`${name}: duplicate registration ("${def.id}")`);
      const entry = { def };
      entries.push(entry);
      byId.set(def.id, entry);
      changed();
      return { dispose: () => disposeEntry(entry) };
    },
    get(id) {
      return byId.get(id)?.def;
    },
    /** The same array until the registry changes. */
    list() {
      snapshot ??= entries.map((entry) => entry.def);
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get version() {
      return version;
    }
  };
}

// shared/extension-api/dialects/registry.ts
var cores = createRegistry("dialects");
function dialectRules(id) {
  return cores.get(id) ?? ANSI_DIALECT;
}
function dialectCaps(id, area) {
  return dialectRules(id).caps[area];
}

// core/dialects/sql-syntax/registry.ts
function getSqlSyntaxCapabilities(dialect) {
  return dialectCaps(dialect, "sqlSyntax");
}

// electron/adapters/testing/fakeAdapter.ts
function result(rows, sql = "") {
  return { rows, fields: [], executionTimeMs: 0, sql };
}
function clone(value) {
  return structuredClone(value);
}
var OVERRIDE_QUOTE = {
  // FakeAdapter historically leaves Elasticsearch identifiers unquoted for streamTableRows snapshots.
  elasticsearch: (n) => n
};
function createFakeAdapter(fixture, log) {
  const q = OVERRIDE_QUOTE[fixture.dialect] ?? getSqlSyntaxCapabilities(fixture.dialect).quoteIdentifier;
  const tables = fixture.tables ?? [];
  const findTable = (name, schema) => tables.find((t) => t.name === name && (schema === void 0 || !schema || t.schema === schema)) ?? tables.find((t) => t.name === name);
  const record = (method, args) => {
    log.push({ method, args: clone(args) });
    if (fixture.failMethods?.includes(method)) {
      throw new Error(`fake ${method} failed`);
    }
  };
  const tableForSql = (sql) => {
    const candidates = tables.flatMap((t) => [
      { t, qt: `${q(t.schema)}.${q(t.name)}` },
      { t, qt: q(t.name) }
    ]);
    return candidates.find(({ qt }) => sql.includes(`FROM ${qt} `) || sql.endsWith(`FROM ${qt}`))?.t;
  };
  const runQuery = (sql, params = []) => {
    if (fixture.failQueries?.some((re) => re.test(sql))) {
      throw new Error(`fake query failed: ${sql.slice(0, 60)}`);
    }
    for (const rule of fixture.catalog ?? []) {
      if (rule.match.test(sql)) {
        return result(clone(typeof rule.rows === "function" ? rule.rows(params) : rule.rows), sql);
      }
    }
    const table = tableForSql(sql);
    if (table && /COUNT\(\*\) as cnt/i.test(sql)) {
      return result([{ cnt: (table.rows ?? []).length }], sql);
    }
    if (table && /^\s*SELECT/i.test(sql) && /ORDER BY|LIMIT|OFFSET/i.test(sql)) {
      const firstPage = params.length === 0 && !/OFFSET [1-9]/.test(sql);
      return result(firstPage ? clone(table.rows ?? []) : [], sql);
    }
    return result([], sql);
  };
  const adapter = {
    dialect: fixture.dialect,
    quoteIdentifier: q,
    isMariaDB: fixture.isMariaDB,
    async getVersion() {
      return fixture.version ?? "fake 1.0";
    },
    async connect() {
    },
    async disconnect() {
    },
    async ping() {
      return true;
    },
    async query(sql, params = [], database) {
      record("query", [sql, params, database]);
      return runQuery(sql, params);
    },
    async beginTransaction(database) {
      record("beginTransaction", [database]);
    },
    async commit() {
      record("commit", []);
    },
    async rollback() {
      record("rollback", []);
    },
    async createDatabase(name) {
      record("createDatabase", [name]);
    },
    async dropDatabase(name) {
      record("dropDatabase", [name]);
    },
    async getSchemas() {
      return clone(fixture.schemas ?? []);
    },
    async getTables(_db, schema) {
      return tables.filter((t) => !schema || t.schema === schema || !fixture.schemas).map((t) => ({ name: t.name, type: t.kind ?? "table" }));
    },
    async getColumns(_db, table, schema) {
      return clone(findTable(table, schema)?.columns ?? []);
    },
    async getIndexes(_db, table, schema) {
      return clone(findTable(table, schema)?.indexes ?? []);
    },
    async getForeignKeys(_db, table, schema) {
      return clone(findTable(table, schema)?.foreignKeys ?? []);
    },
    async getCheckConstraints(_db, table, schema) {
      return clone(findTable(table, schema)?.checks ?? []);
    },
    async getExclusionConstraints() {
      return [];
    },
    async getPrimaryKeys(_db, table, schema) {
      const t = findTable(table, schema);
      return clone(
        t?.primaryKeys ?? (t?.columns ?? []).filter((c) => c.isPrimaryKey).map((c) => c.name)
      );
    },
    async getView(_db, name, schema) {
      const t = findTable(name, schema);
      if (!t?.view) throw new Error(`fake view ${name} not found`);
      return clone(t.view);
    },
    async getMaterializedView(_db, name, schema) {
      const t = findTable(name, schema);
      if (!t?.view) throw new Error(`fake materialized view ${name} not found`);
      return clone(t.view);
    },
    async getTriggers(_db, schema) {
      return (fixture.triggers ?? []).filter((t) => !schema || t.schema === schema || !fixture.schemas).map((t) => ({
        name: t.def.name,
        event: t.def.event,
        timing: t.def.timing,
        table: t.def.table
      }));
    },
    async getTrigger(_db, name) {
      record("source:getTrigger", [name]);
      const trg = (fixture.triggers ?? []).find((t) => t.def.name === name);
      if (!trg) throw new Error(`fake trigger ${name} not found`);
      return clone(trg.def);
    },
    async getEvents() {
      return (fixture.events ?? []).map((e) => ({ name: e.name, status: "ENABLED", type: e.type }));
    },
    async getEvent(_db, name) {
      const ev = (fixture.events ?? []).find((e) => e.name === name);
      if (!ev) throw new Error(`fake event ${name} not found`);
      return clone(ev);
    },
    async createOrReplaceView(database, def, schema) {
      record("createOrReplaceView", [database, def, schema]);
    },
    async dropView(database, name, schema) {
      record("dropView", [database, name, schema]);
    },
    async createTrigger(database, def, schema) {
      record("createTrigger", [database, def, schema]);
    },
    async dropTrigger(database, name, schema) {
      record("dropTrigger", [database, name, schema]);
    },
    async createEvent(database, def) {
      record("createEvent", [database, def]);
    },
    async dropEvent(database, name) {
      record("dropEvent", [database, name]);
    },
    async createOrReplaceFunction(database, def) {
      record("createOrReplaceFunction", [database, def]);
    },
    async createOrReplaceProcedure(database, def) {
      record("createOrReplaceProcedure", [database, def]);
    }
  };
  addOptionalMethods(adapter, fixture, record, runQuery);
  return adapter;
}
function addOptionalMethods(adapter, fixture, record, runQuery) {
  if (fixture.functions) {
    adapter.getFunctions = async (_db, schema) => (fixture.functions ?? []).filter((f) => !schema || f.schema === schema || !fixture.schemas).map((f) => ({ ...clone(f.info), definition: void 0 }));
    adapter.getFunction = async (_db, name) => {
      const fn = (fixture.functions ?? []).find((f) => f.info.name === name);
      if (!fn) throw new Error(`fake function ${name} not found`);
      return clone(fn.info);
    };
  }
  if (fixture.procedures) {
    adapter.getProcedures = async (_db, schema) => (fixture.procedures ?? []).filter((f) => !schema || f.schema === schema || !fixture.schemas).map((f) => clone(f.info));
    adapter.getProcedure = async (_db, name) => {
      const fn = (fixture.procedures ?? []).find((f) => f.info.name === name);
      if (!fn) throw new Error(`fake procedure ${name} not found`);
      return clone(fn.info);
    };
  }
  if (fixture.sequences) {
    adapter.getSequences = async (_db, schema) => (fixture.sequences ?? []).filter((s) => !schema || s.schema === schema || !fixture.schemas).map((s) => clone(s.info));
  }
  if (fixture.materializedViews) {
    adapter.createMaterializedView = async (database, def, schema) => {
      record("createMaterializedView", [database, def, schema]);
    };
    adapter.refreshMaterializedView = async (database, name, schema) => {
      record("refreshMaterializedView", [database, name, schema]);
    };
    adapter.dropMaterializedView = async (database, name, schema) => {
      record("dropMaterializedView", [database, name, schema]);
    };
  }
  if (fixture.snapshot) {
    adapter.beginReadSnapshot = async (database) => {
      record("beginReadSnapshot", [database]);
      return {
        snapshotId: "snap-1",
        warnings: ["fake snapshot note"],
        nonSnapshotTables: [{ name: "legacy_myisam", engine: "MyISAM" }]
      };
    };
    adapter.querySnapshot = async (snapshotId, sql, params = []) => {
      record("querySnapshot", [snapshotId, sql, params]);
      return runQuery(sql, params);
    };
    adapter.endReadSnapshot = async (snapshotId) => {
      record("endReadSnapshot", [snapshotId]);
    };
  }
}

// electron/adapters/testing/columns.ts
function col(name, type, extra = {}) {
  return {
    name,
    type,
    nullable: true,
    isPrimaryKey: false,
    isAutoIncrement: false,
    ...extra
  };
}
function pk(name, type, extra = {}) {
  return col(name, type, { nullable: false, isPrimaryKey: true, ...extra });
}
export {
  col,
  createFakeAdapter,
  pk
};
