import { quoteBacktick, type ExportDialectStrategy } from '@host/main/dialects';

// Copied from the export fallback the pack used before it moved to ANSI (#393), so this pack's dumps stay as they were.
// The engine reports no definer, algorithm, security or check option for a view, so those clauses never appear.
/** Backtick-quoted view, trigger and event statements for a dump. */
export const backtickObjectStrategy = {
  dropEventSql: name => `DROP EVENT IF EXISTS ${quoteBacktick(name)};`,
  dropTriggerSql: async (_source, _database, trigger) =>
    `DROP TRIGGER IF EXISTS ${quoteBacktick(trigger.name)};`,
  dropViewSql: view => `DROP VIEW IF EXISTS ${quoteBacktick(view.name)};`,
  async viewDdl(source, database, view) {
    const viewDef = await source.getView(database, view.name, view.schema);
    return `CREATE OR REPLACE VIEW ${quoteBacktick(viewDef.name)} AS ${viewDef.body};`;
  },
  async triggerDdl(source, database, trigger) {
    const trgDef = await source.getTrigger(database, trigger.name, trigger.schema);
    const body = trgDef.body.trim();
    const cleanBody = body.endsWith(';') ? body.slice(0, -1) : body;
    return `DELIMITER ;;
CREATE TRIGGER ${quoteBacktick(trgDef.name)} ${trgDef.timing} ${trgDef.event} ON ${quoteBacktick(trgDef.table)} FOR EACH ROW
${cleanBody};;
DELIMITER ;
`;
  }
} satisfies Partial<ExportDialectStrategy>;
