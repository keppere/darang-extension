// ──────────────────────────────────────────────
// dashboardVariables.ts — Utilities for scanning and matching dashboard variables in SQL
// ──────────────────────────────────────────────

import type { DashboardWidget } from '@shared/types/query.types';

/**
 * Names from `names` that `sql` uses as `$name`, `${name}` or `${name:format}`.
 * Results are unique and in `names` order.
 */
export function findReferencedVariableNames(sql: string, names: string[]): string[] {
  if (!sql || !names || names.length === 0) return [];

  const matched: string[] = [];
  const seen = new Set<string>();

  for (const name of names) {
    if (!name || seen.has(name)) continue;
    if (name.startsWith('__') || name.startsWith('$__')) continue;

    const escapedName = name.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
    const bracketRegex = new RegExp('\\$\\{' + escapedName + '(?:\\:[a-zA-Z0-9_]+)?\\}');
    const plainRegex = new RegExp('(?<![\\w$])\\$' + escapedName + '(?![\\w$])');

    if (bracketRegex.test(sql) || plainRegex.test(sql)) {
      matched.push(name);
      seen.add(name);
    }
  }

  return matched;
}

/**
 * True when the widget's SQL (its `sql` and every `targets[].sql` if the type has one) uses `name`.
 */
export function widgetReferencesVariable(
  widget: Pick<DashboardWidget, 'sql'> & { targets?: { sql?: string }[] },
  name: string
): boolean {
  if (!widget || !name) return false;
  if (name.startsWith('__') || name.startsWith('$__')) return false;

  const names = [name];
  if (widget.sql && findReferencedVariableNames(widget.sql, names).length > 0) {
    return true;
  }
  if (widget.targets && Array.isArray(widget.targets)) {
    for (const target of widget.targets) {
      if (target?.sql && findReferencedVariableNames(target.sql, names).length > 0) {
        return true;
      }
    }
  }
  return false;
}
