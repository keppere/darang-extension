import { createElement } from 'react';
import { FileJson } from 'lucide-react';
import { defineRendererExtension } from '@host/renderer/define';
import { mongoCore } from '@ext/dialect-mongodb/shared';
import { mongoConnectionUi } from './connection';
import { forgetSettings } from './documents/documentsMemory';
import { LazyMongoDocumentsTab, MONGO_DOCUMENTS_TAB_KIND } from './documents/mongoDocumentsTabKind';
import { forgetStagedEdits, stagedEdits } from './documents/stagedEdits.store';
import { mongoEditorUi } from './editor';
import { mongoIcon } from './icon';
import { mongoQueryModes } from './queryModes';
import { mongoResultsUi } from './results';
import { MongoTelemetryProvider } from './telemetry';
import { TransferDialogs } from './transfer/TransferDialogs';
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
    ctx.appEffects.register(TransferDialogs);
    ctx.tabKinds.register({
      id: MONGO_DOCUMENTS_TAB_KIND,
      title: 'Documents',
      component: LazyMongoDocumentsTab,
      icon: () => createElement(FileJson, { size: 14, className: 'text-accent' }),
      scope: 'session',
      persisted: true,
      unsavedEdits: {
        count: tabId => stagedEdits(tabId).documents.length,
        describe: count =>
          `${count} document${count === 1 ? '' : 's'} with changes that were never saved`
      },
      onClosed: (_payload, tabId) => {
        forgetSettings(tabId);
        forgetStagedEdits(tabId);
      }
    });
  }
});

export const mongoRendererPack = mongoRenderer.pack;
