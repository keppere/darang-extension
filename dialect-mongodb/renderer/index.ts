import { createElement } from 'react';
import { FileJson } from 'lucide-react';
import { defineRendererExtension } from '@host/renderer/define';
import { mongoCore } from '@ext/dialect-mongodb/shared';
import { mongoConnectionUi } from './connection';
import { forgetSettings } from './documents/documentsMemory';
import { LazyMongoDocumentsTab, MONGO_DOCUMENTS_TAB_KIND } from './documents/mongoDocumentsTabKind';
import { mongoEditorUi } from './editor';
import { mongoIcon } from './icon';
import { mongoQueryModes } from './queryModes';
import { mongoResultsUi } from './results';
import { MongoTelemetryProvider } from './telemetry';
import { mongoUi } from './ui';

export const mongoRenderer = defineRendererExtension({
  kind: 'dialect',
  core: mongoCore,
  ui: mongoUi,
  editor: mongoEditorUi,
  results: mongoResultsUi,
  queryModes: mongoQueryModes,
  connection: mongoConnectionUi,
  icon: mongoIcon,
  telemetry: new MongoTelemetryProvider(),
  activate(ctx) {
    ctx.tabKinds.register({
      id: MONGO_DOCUMENTS_TAB_KIND,
      title: 'Documents',
      component: LazyMongoDocumentsTab,
      icon: () => createElement(FileJson, { size: 14, className: 'text-accent' }),
      scope: 'session',
      persisted: true,
      onClosed: (_payload, tabId) => forgetSettings(tabId)
    });
  }
});

export const mongoRendererPack = mongoRenderer.pack;
