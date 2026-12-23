// ──────────────────────────────────────────────
// SqliteQueryPlan — renders `EXPLAIN QUERY PLAN` output as an indented tree.
// SQLite returns flat rows (id, parent, notused, detail); `id`/`parent` form the tree.
// ──────────────────────────────────────────────

declare module '@host/renderer/dialects' {
  interface ExtensionPlanViewKinds {
    'sqlite-table': true;
  }
}

interface PlanRow {
  id: number;
  parent: number;
  detail: string;
}

/** True when a result's columns are SQLite/D1 `EXPLAIN QUERY PLAN` output (exact `id, parent, notused, detail`). */
export function isSqliteQueryPlan(fields: Array<{ name: string }>): boolean {
  return fields.map(f => f.name).join(',') === 'id,parent,notused,detail';
}

interface PlanNode extends PlanRow {
  children: PlanNode[];
}

/** Rough severity of one plan step, used only for colour-coding. */
export function severity(detail: string): 'warn' | 'info' | 'ok' {
  const d = detail.toUpperCase();
  if (/\bUSE TEMP B-TREE\b/.test(d)) return 'warn';
  if (/^\s*SCAN\b/.test(d) && !/USING (COVERING )?INDEX/.test(d)) return 'warn';
  if (/^\s*SEARCH\b/.test(d)) return 'info';
  return 'ok';
}

export function buildTree(rows: PlanRow[]): PlanNode[] {
  const byId = new Map<number, PlanNode>();
  for (const r of rows) byId.set(r.id, { ...r, children: [] });
  const roots: PlanNode[] = [];
  for (const node of byId.values()) {
    const parent = byId.get(node.parent);
    if (parent && parent !== node) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

function PlanBranch({ node, depth }: { node: PlanNode; depth: number }) {
  const sev = severity(node.detail);
  const color =
    sev === 'warn'
      ? 'var(--color-warning)'
      : sev === 'info'
        ? 'var(--color-accent)'
        : 'var(--color-text-primary)';
  return (
    <>
      <div
        className="flex items-baseline gap-2 py-1 text-sm font-(--font-mono)"
        style={{ paddingInlineStart: `${depth * 20}px` }}
      >
        <span className="text-text-muted select-none">{depth > 0 ? '└─' : '•'}</span>
        <span style={{ color }}>{node.detail}</span>
        {sev === 'warn' && (
          <span
            className="rounded px-1 text-[10px] uppercase"
            style={{ background: 'var(--color-warning)', color: 'var(--color-text-on-warning)' }}
          >
            {/USE TEMP B-TREE/i.test(node.detail) ? 'temp b-tree' : 'full scan'}
          </span>
        )}
      </div>
      {node.children.map(c => (
        <PlanBranch key={c.id} node={c} depth={depth + 1} />
      ))}
    </>
  );
}

export function SqliteQueryPlan({ rows }: { rows: Array<Record<string, unknown>> }) {
  const planRows: PlanRow[] = rows.map(r => ({
    id: Number(r.id),
    parent: Number(r.parent),
    detail: String(r.detail ?? '')
  }));
  const tree = buildTree(planRows);

  return (
    <div className="bg-bg-app h-full w-full overflow-auto p-4">
      <div className="text-text-secondary mb-3 text-xs font-semibold tracking-wide uppercase">
        Query plan
      </div>
      {tree.length === 0 ? (
        <div className="text-text-muted text-sm">No plan steps.</div>
      ) : (
        tree.map(n => <PlanBranch key={n.id} node={n} depth={0} />)
      )}
      <div className="text-text-muted mt-4 text-xs">
        <span style={{ color: 'var(--color-warning)' }}>■</span> full table scan / temp B-tree
        &nbsp;&nbsp;
        <span style={{ color: 'var(--color-accent)' }}>■</span> indexed search
      </div>
    </div>
  );
}
