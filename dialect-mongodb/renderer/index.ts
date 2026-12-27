import { createElement } from 'react';
import {
  Activity,
  FileJson,
  Layers,
  ListOrdered,
  ListTree,
  Network,
  Radio,
  ScrollText,
  Workflow
} from 'lucide-react';
import { defineRendererExtension } from '@host/renderer/define';
import { mongoCore } from '@ext/dialect-mongodb/shared';
import { forgetChanges } from './changes/changesMemory';
import {
  LazyMongoChangesTab,
  LazyMongoIndexesTab,
  LazyMongoSchemaTab,
  MONGO_CHANGES_TAB_KIND,
  MONGO_INDEXES_TAB_KIND,
  MONGO_SCHEMA_TAB_KIND
} from './collectionTabs';
import { mongoConnectionUi } from './connection';
import { forgetSettings } from './documents/documentsMemory';
import { LazyMongoDocumentsTab, MONGO_DOCUMENTS_TAB_KIND } from './documents/mongoDocumentsTabKind';
import {
  forgetStagedEdits,
  stagedEdits,
  subscribeStagedEdits
} from './documents/stagedEdits.store';
import { mongoEditorUi } from './editor';
import { forgetExplain } from './explain/explainMemory';
import { LazyMongoExplainTab, MONGO_EXPLAIN_TAB_KIND } from './explain/explainTabKind';
import { mongoIcon } from './icon';
import { MongoAppEffects } from './MongoAppEffects';
import {
  LazyMongoInsightsTab,
  LazyMongoLogsTab,
  MONGO_INSIGHTS_TAB_KIND,
  MONGO_LOGS_TAB_KIND
} from './insights/insightsTabKinds';
import {
  hasUnsavedPipeline,
  LazyMongoPipelineTab,
  MONGO_PIPELINE_TAB_KIND
} from './pipeline/pipelineTab';
import { mongoQueryModes } from './queryModes';
import { mongoResultsUi } from './results';
import {
  forgetIndexChanges,
  indexChanges,
  subscribeIndexChanges
} from './indexes/indexChanges.store';
import { MongoTelemetryProvider } from './telemetry';
import { LazyMongoTopologyTab, MONGO_TOPOLOGY_TAB_KIND } from './topology/topologyTabKind';
import { mongoUi } from './ui';
import {
  forgetValidationDraft,
  hasUnsavedRules,
  subscribeValidationDrafts
} from './validation/validationDrafts.store';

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
      ownsSave: true,
      unsavedEdits: {
        count: tabId => stagedEdits(tabId).documents.length,
        describe: count =>
          `${count} document${count === 1 ? '' : 's'} with changes that were never saved`,
        subscribe: subscribeStagedEdits
      },
      onClosed: (_payload, tabId) => {
        forgetSettings(tabId);
        forgetStagedEdits(tabId);
      }
    });
    ctx.tabKinds.register({
      id: MONGO_SCHEMA_TAB_KIND,
      title: 'Schema',
      component: LazyMongoSchemaTab,
      icon: () => createElement(ListTree, TAB_ICON),
      scope: 'session',
      persisted: true,
      ownsSave: true,
      unsavedEdits: {
        count: tabId => (hasUnsavedRules(tabId) ? 1 : 0),
        describe: () => 'validation rules that were never saved',
        subscribe: subscribeValidationDrafts
      },
      onClosed: (_payload, tabId) => forgetValidationDraft(tabId)
    });
    ctx.tabKinds.register({
      id: MONGO_INDEXES_TAB_KIND,
      title: 'Indexes',
      component: LazyMongoIndexesTab,
      icon: () => createElement(ListOrdered, TAB_ICON),
      scope: 'session',
      persisted: true,
      ownsSave: true,
      unsavedEdits: {
        count: tabId => indexChanges(tabId).list.length,
        describe: count => `${count} change${count === 1 ? '' : 's'} to indexes never saved`,
        subscribe: subscribeIndexChanges
      },
      onClosed: (_payload, tabId) => forgetIndexChanges(tabId)
    });
    ctx.tabKinds.register({
      id: MONGO_PIPELINE_TAB_KIND,
      title: 'Pipeline',
      component: LazyMongoPipelineTab,
      icon: () => createElement(Layers, TAB_ICON),
      scope: 'session',
      persisted: true,
      unsavedEdits: {
        count: tabId => (hasUnsavedPipeline(tabId) ? 1 : 0),
        describe: count =>
          count === 1
            ? 'a pipeline that was never saved'
            : `${count} pipelines that were never saved`,
        // The payload holds the text.
        subscribe: () => () => {}
      }
    });
    ctx.tabKinds.register({
      id: MONGO_CHANGES_TAB_KIND,
      title: 'Changes',
      component: LazyMongoChangesTab,
      icon: () => createElement(Radio, TAB_ICON),
      scope: 'session',
      persisted: true,
      onClosed: (_payload, tabId) => forgetChanges(tabId)
    });
    ctx.tabKinds.register({
      id: MONGO_EXPLAIN_TAB_KIND,
      title: 'Explain',
      component: LazyMongoExplainTab,
      icon: () => createElement(Workflow, TAB_ICON),
      scope: 'session',
      // Its payload is a query, whose filter can hold personal data.
      persisted: false,
      onClosed: (_payload, tabId) => forgetExplain(tabId)
    });
    ctx.tabKinds.register({
      id: MONGO_TOPOLOGY_TAB_KIND,
      title: 'Topology',
      component: LazyMongoTopologyTab,
      icon: () => createElement(Network, TAB_ICON),
      scope: 'session',
      persisted: true
    });
    ctx.tabKinds.register({
      id: MONGO_INSIGHTS_TAB_KIND,
      title: 'Insights',
      component: LazyMongoInsightsTab,
      icon: () => createElement(Activity, TAB_ICON),
      scope: 'session',
      persisted: true
    });
    ctx.tabKinds.register({
      id: MONGO_LOGS_TAB_KIND,
      title: 'Logs & Queries',
      component: LazyMongoLogsTab,
      icon: () => createElement(ScrollText, TAB_ICON),
      scope: 'session',
      persisted: true
    });
    ctx.appEffects.register(MongoAppEffects);
  }
});

export const mongoRendererPack = mongoRenderer.pack;
