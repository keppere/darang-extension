import { topoSortTables, fkKey } from '@host/main/dialects';
import { tokenize } from '@host/shared/sql';

export interface ViewUsageInfo {
  viewName: string;
  tableName: string;
  viewSchema?: string;
  tableSchema?: string;
}

export interface SortMysqlViewsOptions {
  onCycle?: (cycleViewNames: string[]) => void;
}

/**
 * Topologically sorts MySQL views so that referenced views are created before
 * the views that depend on them.
 *
 * Reads dependencies from information_schema.VIEW_TABLE_USAGE rows.
 * Non-view table dependencies are ignored. View cycles (rare/illegal in MySQL)
 * are guarded against, breaking edges so that cycle views retain their original order.
 */
export function sortMysqlViewsByDependency<T extends { schema: string; name: string }>(
  views: T[],
  usages: ViewUsageInfo[],
  options?: SortMysqlViewsOptions
): T[] {
  if (views.length <= 1) return views;

  const viewNames = new Set(views.map(v => v.name));
  const deps = new Map<string, Set<string>>();

  // Initialize deps for every view
  for (const v of views) {
    deps.set(fkKey(v.schema, v.name), new Set());
  }

  // Find views by key and name for quick lookup
  const viewsByKey = new Map<string, T>();
  const viewsByName = new Map<string, T>();
  for (const v of views) {
    viewsByKey.set(fkKey(v.schema, v.name), v);
    viewsByName.set(v.name, v);
  }

  for (const u of usages) {
    // A dependency on an object of ANOTHER database cannot be ordered inside this dump (and could share a name
    // with one of our views).
    if (u.viewSchema && u.tableSchema && u.viewSchema !== u.tableSchema) continue;
    // Only care if both referencing object and referenced object are in the exported views list
    if (viewNames.has(u.viewName) && viewNames.has(u.tableName)) {
      const fromView = viewsByName.get(u.viewName);
      const toView = viewsByName.get(u.tableName);
      if (fromView && toView) {
        const fromKey = fkKey(fromView.schema, fromView.name);
        const toKey = fkKey(toView.schema, toView.name);
        deps.get(fromKey)?.add(toKey);
      }
    }
  }

  // Detect any cycles in the dependency graph
  const cycleKeys = new Set<string>();
  for (const [node, targets] of deps.entries()) {
    const visited = new Set<string>();
    const q = Array.from(targets);
    while (q.length > 0) {
      const curr = q.pop()!;
      if (curr === node) {
        cycleKeys.add(node);
        break;
      }
      if (!visited.has(curr)) {
        visited.add(curr);
        for (const next of deps.get(curr) ?? []) {
          q.push(next);
        }
      }
    }
  }

  if (cycleKeys.size > 0) {
    if (options?.onCycle) {
      const cycleNames = Array.from(cycleKeys).map(k => viewsByKey.get(k)?.name || k);
      options.onCycle(cycleNames);
    }
    // Remove dependency edges among cycle nodes so they retain their original relative order
    for (const k of cycleKeys) {
      for (const target of cycleKeys) {
        deps.get(k)?.delete(target);
      }
    }
  }

  return topoSortTables(views, deps);
}

/**
 * Strips enclosing backticks from a MySQL identifier and unescapes doubled backticks.
 */
export function unquoteMysqlIdentifier(val: string): string {
  if (val.startsWith('`') && val.endsWith('`') && val.length >= 2) {
    return val.slice(1, -1).replace(/``/g, '`');
  }
  return val;
}

/**
 * Extracts referenced table and view names from a SQL view definition by tokenizing it.
 *
 * Comments and string literals are ignored. Identifiers (backtick-quoted or bare, optionally
 * schema-qualified) that name another view or table of `currentSchema` are returned.
 * Identifiers used as column aliases (`AS alias`) or qualified under a different schema
 * are excluded.
 */
export function extractMysqlTableReferences(
  sql: string,
  currentSchema: string,
  candidateNames?: Set<string>
): string[] {
  const tokens = tokenize(sql, 'mysql').filter(
    t => t.type !== 'whitespace' && t.type !== 'comment'
  );
  const deps = new Set<string>();
  const normCurrentSchema = currentSchema.toLowerCase();

  const candidatesByLower = new Map<string, string>();
  if (candidateNames) {
    for (const name of candidateNames) {
      candidatesByLower.set(name.toLowerCase(), name);
    }
  }

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    // A stored view definition backtick-quotes every identifier, so a bare keyword (ORDER, GROUP,
    // STATUS...) is syntax, never a reference, even when a view happens to carry that name.
    if (token.type !== 'identifier') continue;

    const val = unquoteMysqlIdentifier(token.value);
    const valLower = val.toLowerCase();

    // Check if preceded by AS (an alias definition, not a dependency)
    const prev = i > 0 ? tokens[i - 1] : null;
    if (prev && prev.type === 'keyword' && prev.value.toUpperCase() === 'AS') {
      continue;
    }

    // Check if preceded by a dot: something.val
    const prevDot = i > 1 && tokens[i - 1].type === 'operator' && tokens[i - 1].value === '.';
    if (prevDot) {
      // Check if this is the 3rd part of schema.table.column
      const isThreePart = i > 3 && tokens[i - 3].type === 'operator' && tokens[i - 3].value === '.';
      if (isThreePart) {
        // column in schema.table.column: not a table dependency
        continue;
      }
      const qualifierToken = tokens[i - 2];
      const qualifier = unquoteMysqlIdentifier(qualifierToken.value).toLowerCase();
      // Only a dependency if qualifier is the current schema!
      if (qualifier === normCurrentSchema) {
        if (!candidateNames || candidatesByLower.has(valLower)) {
          deps.add(candidatesByLower.get(valLower) || val);
        }
      }
      continue;
    }

    // Not preceded by dot.
    if (candidateNames) {
      if (candidatesByLower.has(valLower)) {
        deps.add(candidatesByLower.get(valLower)!);
      }
    } else {
      deps.add(val);
    }
  }

  return Array.from(deps);
}

/**
 * Topologically sorts MySQL views using their view definitions from information_schema.VIEWS.
 * If definitions fail to parse or contain cycles, original relative order is preserved and
 * warnings are logged.
 */
export function sortMysqlViewsWithDefinitions<T extends { schema: string; name: string }>(
  views: T[],
  currentSchema: string,
  definitions: Array<{ viewName: string; viewDefinition: string | null }>,
  warn?: (context: string, err: unknown) => void
): T[] {
  if (views.length <= 1) return views;

  const defMap = new Map<string, string>();
  for (const d of definitions) {
    if (d.viewDefinition) {
      defMap.set(d.viewName.toLowerCase(), d.viewDefinition);
    }
  }

  const candidateNames = new Set(views.map(v => v.name));
  const usages: ViewUsageInfo[] = [];

  for (const v of views) {
    const rawDef = defMap.get(v.name.toLowerCase());
    if (!rawDef) {
      continue;
    }
    try {
      const referencedNames = extractMysqlTableReferences(rawDef, currentSchema, candidateNames);
      for (const ref of referencedNames) {
        // A column that happens to be named like the view itself is not a dependency.
        if (ref.toLowerCase() === v.name.toLowerCase()) continue;
        usages.push({
          viewName: v.name,
          tableName: ref,
          viewSchema: v.schema || currentSchema,
          tableSchema: v.schema || currentSchema
        });
      }
    } catch (err) {
      warn?.(`Parse view definition for ${v.name}`, err);
    }
  }

  return sortMysqlViewsByDependency(views, usages, {
    onCycle: cycleNames => {
      warn?.(
        'sortMysqlViews',
        new Error(`View dependency cycle detected involving: ${cycleNames.join(', ')}`)
      );
    }
  });
}
