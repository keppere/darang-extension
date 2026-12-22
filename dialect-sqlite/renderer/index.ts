import { defineRendererExtension } from '@host/renderer/define';
import { sqliteCore } from '@ext/dialect-sqlite/shared';
import { sqliteConnectionUi } from './connection';
import { sqliteEditorUi } from './editor';
import { sqliteIcon } from './icon';
import { sqliteResultsUi } from './results';
import { createSqliteTelemetry } from './telemetry';
import { sqliteUi } from './ui';

/** The dialect's renderer entry: the host registers its core and these halves. */
export const sqliteRenderer = defineRendererExtension({
  kind: 'dialect',
  core: sqliteCore,
  ui: sqliteUi,
  editor: sqliteEditorUi,
  results: sqliteResultsUi,
  connection: sqliteConnectionUi,
  icon: sqliteIcon,
  telemetry: createSqliteTelemetry()
});

export const sqliteRendererPack = sqliteRenderer.pack;
