import { createElement, lazy } from 'react';
import { KeyRound, Network, Radio } from 'lucide-react';
import { defineRendererExtension } from '@host/renderer/define';
import {
  isRedisReadOnly,
  parseRedisDbIndex,
  redisConnectionMode,
  redisCore
} from '@ext/dialect-redis/shared';
import { focusTab, listTabs, openTab } from '@host/renderer/tabs';
import { redisConnectionUi } from './connection';
import { redisEditorUi } from './editor';
import { redisIcon } from './icon';
import { openRedisKeysTab, registerRedisKeyTabs } from './keys/redisKeysTabs';
import { redisQueryModes } from './queryModes';
import { redisResultsUi } from './results';
import { RedisTelemetryProvider } from './telemetry';
import { redisUi } from './ui';

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    'redis-pubsub': { connectionId: string; database: string };
    'redis-cluster': { connectionId: string };
  }
}

const RedisClusterTab = lazy(() =>
  import('./cluster/RedisClusterTab').then(m => ({ default: m.RedisClusterTab }))
);

/** Opens (or focuses) the connection's Cluster tab, which belongs to the connection's session. */
function openRedisClusterTab(connectionId: string): void {
  const existing = listTabs('redis-cluster').find(ref => ref.payload.connectionId === connectionId);
  if (existing) {
    focusTab(existing.tabId);
    return;
  }
  openTab('redis-cluster', { connectionId }, { title: 'Cluster', connectionId, database: 'db0' });
}

const PubSubTab = lazy(() => import('./PubSubTab').then(m => ({ default: m.PubSubTab })));

export const redisRenderer = defineRendererExtension({
  kind: 'dialect',
  core: redisCore,
  ui: redisUi,
  editor: redisEditorUi,
  results: redisResultsUi,
  queryModes: redisQueryModes,
  connection: redisConnectionUi,
  icon: redisIcon,
  telemetry: new RedisTelemetryProvider(),
  databaseChildren: [
    {
      id: 'keys',
      label: 'Keys',
      detail: 'Browse keys',
      icon: size => createElement(KeyRound, { size }),
      open: ({ connectionId, database, config }) => {
        openRedisKeysTab({
          connectionId,
          database: parseRedisDbIndex(database),
          readOnly: isRedisReadOnly(config)
        });
      }
    },
    {
      id: 'cluster',
      label: 'Cluster',
      detail: 'Nodes and slots',
      icon: size => createElement(Network, { size }),
      visible: config => redisConnectionMode(config) === 'cluster',
      open: ({ connectionId }) => openRedisClusterTab(connectionId)
    }
  ],
  activate(ctx) {
    registerRedisKeyTabs(ctx);
    ctx.tabKinds.register({
      id: 'redis-cluster',
      title: 'Cluster',
      component: RedisClusterTab,
      icon: () => createElement(Network, { size: 14, className: 'text-accent' }),
      scope: 'session',
      persisted: false
    });
    ctx.tabKinds.register({
      id: 'redis-pubsub',
      title: 'Pub/Sub',
      component: PubSubTab,
      icon: () => createElement(Radio, { size: 14, className: 'text-accent' }),
      scope: 'session',
      pinned: true,
      persisted: false
    });
  }
});

export const redisRendererPack = redisRenderer.pack;
