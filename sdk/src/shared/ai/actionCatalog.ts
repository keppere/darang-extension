// ──────────────────────────────────────────────
// The action catalog: every action the assistant can propose in the app, with the settings switch
// that gates it and the shape of its parameters.
//
// It is the one list both sides read. The main process takes the valid action types from it and
// checks a proposal against it before the window ever sees it; the renderer's handlers are tested
// against it. `Record<AppAction['type'], …>` makes a new action type fail to compile until it has
// an entry here.
//
// The schemas check what a handler cannot work without (required fields, their basic types,
// closed sets). Deep documents the app validates itself when it applies them (a table definition,
// a widget's styling) are only checked at the top.
// ──────────────────────────────────────────────

import {
  aiConnectionFormKinds,
  aiLauncherApps,
  aiOpenTabKinds,
  AI_FORM_IDS,
  type AIToolDomain,
  type AppAction,
  type CoreAppAction
} from '../types/ai.types';
import { installedKinds, memoByKinds } from '@host/shared/kinds/registry';
import {
  installedDocumentKinds,
  installedSharedContributions,
  memoBySharedContributions
} from '@host/shared/sharedContributions';
import { validateLite, type LiteSchema } from './jsonSchemaLite';

export interface ActionSpec {
  domain: AIToolDomain;
  params: LiteSchema;
  /**
   * What a flat schema cannot say: fields that are required only for one value of another (`open_form`'s
   * fields depend on its `form`). Runs only on an action whose shape already fits `params`; one line per
   * problem, in the same `field: reason` style.
   */
  check?: (action: Record<string, unknown>) => string[];
}

const str: LiteSchema = { type: 'string' };
const text: LiteSchema = { type: 'string', minLength: 1 };
const bool: LiteSchema = { type: 'boolean' };
const strings: LiteSchema = { type: 'array', items: str };
const record: LiteSchema = { type: 'object' };
const obj = (properties: Record<string, LiteSchema>, required: string[] = []): LiteSchema => ({
  type: 'object',
  properties,
  required
});

const isFilled = (v: unknown): boolean => typeof v === 'string' && v.trim().length > 0;
const oneOf = (values: readonly string[]): LiteSchema => ({ type: 'string', enum: values });
const named = (extra: Record<string, LiteSchema> = {}) =>
  obj({ definition: obj({ name: text, ...extra }, ['name', ...Object.keys(extra)]), schema: str }, [
    'definition'
  ]);

/** `open_form`, for these connection kinds (`db` and the installed kinds'). */
const openFormSpec = (connectionKinds: readonly string[]): ActionSpec => ({
  domain: 'forms',
  params: obj(
    {
      form: oneOf(AI_FORM_IDS),
      kind: oneOf(connectionKinds),
      dialect: str,
      draft: record,
      connectionId: str,
      database: str,
      schema: str,
      itemName: str,
      itemType: oneOf(['table', 'view', 'materialized_view', 'trigger', 'event']),
      seqName: str,
      filePath: str,
      lockTarget: bool
    },
    ['form']
  ),
  check: a => {
    if (a.form === 'drop-sequence' && !isFilled(a.seqName))
      return ['seqName: required for form "drop-sequence"'];
    if (a.form === 'run-sql-file' && !isFilled(a.filePath))
      return ['filePath: required for form "run-sql-file"'];
    if (a.itemName !== undefined && a.itemType === undefined && a.form === 'export') {
      return ['itemType: required with itemName'];
    }
    return [];
  }
});

const createDocumentSpec = (docKinds: readonly string[]): ActionSpec => ({
  domain: 'workspace',
  params: obj(
    {
      name: text,
      docType: {
        type: 'string',
        enum: ['query', ...docKinds, 'table', 'folder_tree']
      },
      content: str
    },
    ['name', 'docType']
  )
});

const openTabSpec = (tabKinds: readonly string[]): ActionSpec => ({
  domain: 'tabs',
  params: obj(
    { kind: oneOf(tabKinds), connectionId: str, database: str, schema: str, table: str },
    ['kind']
  ),
  check: a => (a.kind === 'table' && !isFilled(a.table) ? ['table: required for kind "table"'] : [])
});

const openLauncherSpec = (appIds: readonly string[]): ActionSpec => ({
  domain: 'tabs',
  params: obj({ appId: oneOf(appIds), query: str }, ['appId'])
});

/** The core's own actions; extension and connection-kind actions are added in `actionCatalog`. */
const CORE_ACTION_CATALOG: Record<CoreAppAction['type'], ActionSpec> = {
  // Query editor
  create_query_tab: {
    domain: 'query-editor',
    params: obj({ sql: text, title: str, execute: bool }, ['sql'])
  },
  update_query_editor: {
    domain: 'query-editor',
    params: obj({ sql: text, execute: bool }, ['sql'])
  },

  // Result grid
  update_grid_row: {
    domain: 'results-grid',
    params: obj({ tabId: str, table: str, pkValues: record, columnValues: record }, [
      'pkValues',
      'columnValues'
    ])
  },
  insert_grid_row: {
    domain: 'results-grid',
    params: obj({ tabId: str, table: str, columnValues: record }, ['columnValues'])
  },
  delete_grid_row: {
    domain: 'results-grid',
    params: obj({ tabId: str, table: str, pkValues: record }, ['pkValues'])
  },

  // Connections
  switch_connection: {
    domain: 'connections',
    params: obj({ connectionId: text, database: str }, ['connectionId'])
  },
  create_connection: {
    domain: 'connections',
    params: obj(
      {
        name: text,
        dialect: text,
        // No host, port or user for a file/embedded or HTTP-API database.
        host: str,
        port: { type: 'number' },
        user: str,
        database: str,
        ssl: bool
      },
      ['name', 'dialect']
    )
  },
  test_connection: { domain: 'connections', params: obj({ connectionId: text }, ['connectionId']) },
  delete_connection: {
    domain: 'connections',
    params: obj({ connectionId: text }, ['connectionId'])
  },

  // Schema builder
  create_database: {
    domain: 'schema-builder',
    params: obj({ name: text, collation: str }, ['name'])
  },
  create_table: {
    domain: 'schema-builder',
    params: named({ columns: { type: 'array', minItems: 1, items: record } })
  },
  edit_table: {
    domain: 'schema-builder',
    params: obj(
      {
        oldName: text,
        definition: obj({ name: text, columns: { type: 'array', minItems: 1, items: record } }, [
          'name',
          'columns'
        ]),
        schema: str
      },
      ['oldName', 'definition']
    )
  },
  create_or_replace_view: { domain: 'schema-builder', params: named({ body: text }) },
  create_trigger: {
    domain: 'schema-builder',
    // The fields are documented, not required here: the editor the action opens is where a missing one is caught.
    params: obj(
      {
        definition: obj(
          {
            name: text,
            event: oneOf(['INSERT', 'UPDATE', 'DELETE']),
            timing: oneOf(['BEFORE', 'AFTER']),
            table: str,
            body: str
          },
          ['name']
        ),
        schema: str
      },
      ['definition']
    )
  },
  create_event: {
    domain: 'schema-builder',
    params: obj(
      {
        definition: obj(
          {
            name: text,
            body: text,
            type: { type: 'string', enum: ['ONE TIME', 'RECURRING'] },
            status: { type: 'string', enum: ['ENABLE', 'DISABLE', 'DISABLE ON SLAVE'] },
            execute_at: str,
            interval_value: {}, // a model writes 10 as often as "10"
            interval_field: str,
            starts: str,
            ends: str,
            comment: str
          },
          ['name', 'body', 'type']
        )
      },
      ['definition']
    )
  },

  // ERD
  refresh_erd: { domain: 'erd', params: obj({}) },
  rearrange_erd_layout: { domain: 'erd', params: obj({}) },

  // Export
  run_export: {
    domain: 'export',
    params: obj(
      {
        selectedTables: strings,
        selectedViews: strings,
        selectedTriggers: strings,
        selectedEvents: strings,
        selectedFunctions: strings,
        selectedSequences: strings,
        format: { type: 'string', enum: ['sql', 'csv', 'json'] },
        destination: { type: 'string', enum: ['file', 'connection', 'clipboard'] },
        suggestedFileName: str,
        targetConnectionId: str,
        targetDatabase: str,
        options: record
      },
      ['format', 'destination']
    )
  },

  // Documents and projects
  create_document: createDocumentSpec([]),
  rename_document: { domain: 'workspace', params: obj({ id: text, name: text }, ['id', 'name']) },
  delete_document: { domain: 'workspace', params: obj({ id: text }, ['id']) },
  create_project: { domain: 'workspace', params: obj({ name: text }, ['name']) },
  delete_project: { domain: 'workspace', params: obj({ id: text }, ['id']) },

  // Files and clipboard
  export_text_to_file: {
    domain: 'file-export',
    params: obj({ content: str, suggestedFileName: text }, ['content', 'suggestedFileName'])
  },
  copy_to_clipboard: { domain: 'file-export', params: obj({ text: str }, ['text']) },

  // Tabs and navigation
  open_tab: openTabSpec([]),
  activate_tab: { domain: 'tabs', params: obj({ tabId: text }, ['tabId']) },
  close_tab: { domain: 'tabs', params: obj({ tabId: text }, ['tabId']) },
  rename_tab: { domain: 'tabs', params: obj({ tabId: text, title: text }, ['tabId', 'title']) },
  open_launcher: openLauncherSpec([]),

  // Forms: opened pre-filled, never submitted
  open_form: openFormSpec(['db']),

  // Run and refresh
  run_query_tab: {
    domain: 'run',
    params: obj({ tabId: str, scope: oneOf(['all', 'cursor', 'selection']) })
  },
  refresh_dashboard: { domain: 'run', params: obj({ tabId: str, widgetId: str }) },
  stop_query: { domain: 'run', params: obj({ tabId: str }) },
  format_sql: {
    domain: 'run',
    params: obj({ tabId: str, mode: oneOf(['sql', 'minify', 'compact', 'none']) })
  },

  // Settings
  open_settings: { domain: 'settings', params: obj({ page: text }, ['page']) },
  set_setting: {
    domain: 'settings',
    // `value` is a string for every setting today; a model writes true / 14 as often as "on" / "14".
    params: obj({ id: text, value: {} }, ['id', 'value'])
  },

  // Help and guided tours: an overlay only, nothing is clicked or changed. Which targets exist is the
  // window's call (an unknown or unmounted one is an error outcome that names the available ones).
  highlight_element: { domain: 'help', params: obj({ target: text, text: str }, ['target']) },
  start_tour: {
    domain: 'help',
    params: obj(
      {
        steps: {
          type: 'array',
          minItems: 1,
          items: obj({ target: text, text }, ['target', 'text'])
        }
      },
      ['steps']
    ),
    check: a => (Array.isArray(a.steps) && a.steps.length > 8 ? ['steps: at most 8 steps'] : [])
  }
};

const currentKinds = memoByKinds(() => installedKinds());
const currentContributions = memoBySharedContributions(() => installedSharedContributions());

let lastKinds: ReturnType<typeof currentKinds> | undefined;
let lastContributions: ReturnType<typeof currentContributions> | undefined;
let cachedCatalog: Readonly<Record<string, ActionSpec>> | undefined;

/**
 * Every action the assistant can propose in this process: query editor, extension actions, the rest
 * of core, then each installed kind's pages, in registration order.
 * Read at call time: extension packages register after this module loads.
 */
export function actionCatalog(): Readonly<Record<string, ActionSpec>> {
  const kinds = currentKinds();
  const contributions = currentContributions();
  if (cachedCatalog && kinds === lastKinds && contributions === lastContributions) {
    return cachedCatalog;
  }
  const { create_query_tab, update_query_editor, ...restCore } = CORE_ACTION_CATALOG;
  const catalog: Record<string, ActionSpec> = {
    create_query_tab,
    update_query_editor
  };
  for (const contribution of contributions) {
    if (contribution.ai) Object.assign(catalog, contribution.ai.actions);
  }
  Object.assign(catalog, restCore);
  const creatableDocKinds = installedDocumentKinds()
    .filter(kind => kind.aiCreatable)
    .map(kind => kind.id);
  catalog.create_document = createDocumentSpec(creatableDocKinds);
  catalog.open_tab = openTabSpec(aiOpenTabKinds());
  catalog.open_launcher = openLauncherSpec(aiLauncherApps());
  catalog.open_form = openFormSpec(aiConnectionFormKinds());
  for (const kind of kinds) Object.assign(catalog, kind.ai.actions);
  lastKinds = kinds;
  lastContributions = contributions;
  cachedCatalog = catalog;
  return catalog;
}

/** The spec of `type`, or undefined when no installed part of the app has that action. */
export const actionSpec = (type: string): ActionSpec | undefined =>
  Object.hasOwn(actionCatalog(), type) ? actionCatalog()[type] : undefined;

export type ActionType = AppAction['type'];

export const isActionType = (type: unknown): type is ActionType =>
  typeof type === 'string' && actionSpec(type) !== undefined;

/** The action types the model may propose, given which settings switches are on. */
export function actionTypesFor(
  enabled: Partial<Record<AIToolDomain, boolean>> | undefined
): Set<ActionType> {
  return new Set(
    Object.entries(actionCatalog())
      .filter(([, spec]) => enabled?.[spec.domain] !== false)
      .map(([type]) => type)
      .filter(isActionType)
  );
}

/** What is wrong with one action's shape, one line per problem. Empty when it fits. */
export function validateAction(action: { type: string }): string[] {
  if (!action || typeof action !== 'object') return ['must be an object with a "type"'];
  const spec = actionSpec(action.type);
  if (!spec) return [`type: "${action.type}" is not an action type`];
  const problems = validateLite(action, spec.params);
  if (problems.length > 0 || !spec.check) return problems;
  return spec.check(action as Record<string, unknown>);
}

// ── The short form of an action, for the model ─────────────────────────────
//
// Describing every action with prose cost about 6,000 tokens in every model request. The names and fields come
// from the schemas above instead, which cannot drift from what is checked, and the meaning of the fields stays
// in each area's prose (`describe_actions` hands it over on request).

/** Values of a closed set shown before "…": a long list (tab kinds) is in the error a wrong value gets. */
const MAX_SHOWN_VALUES = 6;

function describeShape(schema: LiteSchema, depth: number): string {
  if (schema.enum) {
    const shown = schema.enum.slice(0, MAX_SHOWN_VALUES).map(String).join('|');
    return schema.enum.length > MAX_SHOWN_VALUES ? `${shown}|…` : shown;
  }
  switch (schema.type) {
    case 'boolean':
      return 'bool';
    case 'number':
    case 'integer':
      return 'number';
    case 'array':
      return `[${schema.items ? describeShape(schema.items, depth) : 'any'}]`;
    case 'object': {
      const props = Object.entries(schema.properties ?? {});
      // A free-form object, or one nested too deep to be worth listing.
      if (props.length === 0 || depth >= 2) return '{…}';
      const required = new Set(schema.required ?? []);
      return `{${props
        .map(([name, child]) => describeField(name, child, required.has(name), depth + 1))
        .join(', ')}}`;
    }
    default:
      return '';
  }
}

function describeField(name: string, schema: LiteSchema, required: boolean, depth: number): string {
  const shape = describeShape(schema, depth);
  const label = required ? name : `${name}?`;
  // A plain string needs no type; booleans, numbers, sets and nested shapes do.
  return shape ? `${label}: ${shape}` : label;
}

/** `create_query_tab {sql, title?, execute?: bool}`: the action's name and its fields, from the schema the proposal is checked against. */
export function describeActionSignature(type: string): string {
  const params = actionSpec(type)?.params ?? {};
  const required = new Set(params.required ?? []);
  const fields = Object.entries(params.properties ?? {}).map(([name, schema]) =>
    describeField(name, schema, required.has(name), 1)
  );
  return fields.length > 0 ? `${type} {${fields.join(', ')}}` : type;
}

/** The action areas (`AIToolDomain`) that have at least one of these types, in catalog order, each with its signatures. */
export function describeActionAreas(
  types: Iterable<ActionType>
): { domain: AIToolDomain; signatures: string[] }[] {
  const wanted = new Set<string>(types);
  const areas = new Map<AIToolDomain, string[]>();
  for (const [type, { domain }] of Object.entries(actionCatalog())) {
    if (!wanted.has(type)) continue;
    areas.set(domain, [...(areas.get(domain) ?? []), describeActionSignature(type)]);
  }
  return [...areas].map(([domain, signatures]) => ({ domain, signatures }));
}
