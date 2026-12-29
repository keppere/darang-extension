import {
  quoteBacktick,
  type DatabaseAdapter,
  type ExportDialectStrategy
} from '@host/main/dialects';
import {
  buildMysqlEventDdl,
  formatMysqlDefiner,
  stripDefinerClause,
  underSqlMode
} from '@ext/dialect-mysql/shared/mysqlDump';

/** Backtick-quoted view DDL with the view's algorithm, definer, security and check option. */
export async function mysqlViewDdl(
  source: DatabaseAdapter,
  database: string,
  viewName: string,
  schema: string
): Promise<string> {
  const viewDef = await source.getView(database, viewName, schema);
  const algo =
    viewDef.algorithm && viewDef.algorithm !== 'UNDEFINED'
      ? `ALGORITHM = ${viewDef.algorithm} `
      : '';
  const definerPart = viewDef.definer ? `DEFINER = ${formatMysqlDefiner(viewDef.definer)} ` : '';
  const sec = viewDef.securityType ? `SQL SECURITY ${viewDef.securityType} ` : '';
  const check =
    viewDef.checkOption && viewDef.checkOption !== 'NONE'
      ? ` WITH ${viewDef.checkOption} CHECK OPTION`
      : '';
  return `CREATE OR REPLACE ${algo}${definerPart}${sec}VIEW ${quoteBacktick(viewDef.name)} AS ${viewDef.body}${check};`;
}

// Trigger and event DDL is deliberately NOT qualified with the source database name: a dump has to load into
// whichever database the user selects (or the one a `USE` just chose). A qualified name would create the object in
// (or fail against) the SOURCE database when the target has another name. The same holds for the
// `DROP TRIGGER/EVENT IF EXISTS` lines: qualified, they DROP the source's objects when the dump is loaded elsewhere
// (found by the 474 MB volume run, which reloaded a whole-database dump into a copy).
/** Trigger DDL wrapped in `DELIMITER ;;`. */
export async function mysqlTriggerDdl(
  source: DatabaseAdapter,
  database: string,
  triggerName: string,
  schema: string
): Promise<string> {
  const trgDef = await source.getTrigger(database, triggerName, schema);
  const cleanBody = trgDef.body.trim().endsWith(';')
    ? trgDef.body.trim().slice(0, -1)
    : trgDef.body.trim();
  const definerPart = trgDef.definer ? `DEFINER = ${formatMysqlDefiner(trgDef.definer)} ` : '';
  const create = `DELIMITER ;;
CREATE ${definerPart}TRIGGER ${quoteBacktick(trgDef.name)} ${trgDef.timing} ${trgDef.event} ON ${quoteBacktick(trgDef.table)} FOR EACH ROW
${cleanBody};;
DELIMITER ;
`;
  return underSqlMode(create, trgDef.sqlMode);
}

/** The strategy fields for views, triggers and events: backtick names, definers, `DELIMITER ;;` bodies. */
export const mysqlObjectStrategy = {
  dropEventSql: name => `DROP EVENT IF EXISTS ${quoteBacktick(name)};`,
  dropTriggerSql: async (_source, _database, trigger) =>
    `DROP TRIGGER IF EXISTS ${quoteBacktick(trigger.name)};`,
  dropViewSql: view => `DROP VIEW IF EXISTS ${quoteBacktick(view.name)};`,
  viewDdl: (source, database, view) => mysqlViewDdl(source, database, view.name, view.schema),
  triggerDdl: (source, database, trigger) =>
    mysqlTriggerDdl(source, database, trigger.name, trigger.schema),
  eventDdl: buildMysqlEventDdl,
  stripDefiner: stripDefinerClause
} satisfies Partial<ExportDialectStrategy>;
