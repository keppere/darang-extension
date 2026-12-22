import { defineRendererExtension } from '@host/renderer/define';
import { elasticsearchCore } from '@ext/dialect-elasticsearch/shared';
import { elasticsearchConnectionUi } from './connection';
import { elasticsearchEditorUi } from './editor';
import { elasticsearchIcon } from './icon';
import { elasticsearchQueryModes } from './queryModes';
import { elasticsearchResultsUi } from './results';
import { ElasticsearchProvider } from './telemetry';
import { elasticsearchUi } from './ui';

/** The dialect's renderer entry: the host registers its core and these halves. */
export const elasticsearchRenderer = defineRendererExtension({
  kind: 'dialect',
  core: elasticsearchCore,
  ui: elasticsearchUi,
  editor: elasticsearchEditorUi,
  results: elasticsearchResultsUi,
  queryModes: elasticsearchQueryModes,
  connection: elasticsearchConnectionUi,
  icon: elasticsearchIcon,
  telemetry: new ElasticsearchProvider()
});

export const elasticsearchRendererPack = elasticsearchRenderer.pack;
