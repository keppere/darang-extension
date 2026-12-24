import { createElement } from 'react';
import { FileJson, ListOrdered, ListTree } from 'lucide-react';
import { defineRendererExtension } from '@host/renderer/define';
import { mongoCore } from '@ext/dialect-mongodb/shared';
import {
  LazyMongoIndexesTab,
  LazyMongoSchemaTab,
  MONGO_INDEXES_TAB_KIND,
  MONGO_SCHEMA_TAB_KIND
} from './collectionTabs';
import { NewCollectionHost } from './collections/NewCollectionHost';
import { mongoConnectionUi } from './connection';
import { forgetSettings } from './documents/documentsMemory';
import { LazyMongoDocumentsTab, MONGO_DOCUMENTS_TAB_KIND } from './documents/mongoDocumentsTabKind';
import { mongoEditorUi } from './editor';
import { mongoIcon } from './icon';
import { mongoQueryModes } from './queryModes';
import { mongoResultsUi } from './results';
import { ForgetSchemasOnRefresh } from './schema/ForgetSchemasOnRefresh';
import { MongoTelemetryProvider } from './telemetry';
import { mongoUi } from './ui';

const TAB_ICON = { size: 14, className: 'text-accent' };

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
      icon: () => createElement(FileJson, TAB_ICON),
      scope: 'session',
      persisted: true,
      onClosed: (_payload, tabId) => forgetSettings(tabId)
    });
    ctx.tabKinds.register({
      id: MONGO_SCHEMA_TAB_KIND,
      title: 'Schema',
      component: LazyMongoSchemaTab,
      icon: () => createElement(ListTree, TAB_ICON),
      scope: 'session',
      persisted: true
    });
    ctx.tabKinds.register({
      id: MONGO_INDEXES_TAB_KIND,
      title: 'Indexes',
      component: LazyMongoIndexesTab,
      icon: () => createElement(ListOrdered, TAB_ICON),
      scope: 'session',
      persisted: true
    });
    ctx.appEffects.register(NewCollectionHost);
    ctx.appEffects.register(ForgetSchemasOnRefresh);
  }
});

export const mongoRendererPack = mongoRenderer.pack;
