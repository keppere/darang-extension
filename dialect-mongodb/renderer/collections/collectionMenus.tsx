// ──────────────────────────────────────────────
// collectionMenus.tsx: what the menus of the explorer and the navigator offer on a MongoDB database, collection and view.
// ──────────────────────────────────────────────

import { Activity, Layers, ListOrdered, ListTree, Network, Radio, ScrollText } from 'lucide-react';
import type {
  DatabaseMenuContext,
  OwnItemsContext,
  OwnMenuItems
} from '@host/renderer/explorerMenus';
import { EditIcon, PlusIcon, TrashIcon } from '@host/renderer/icons';
import type { MenuItem } from '@host/renderer/ui';
import { mongoSystemDatabases } from '@ext/dialect-mongodb/shared/caps/connection';
import { isMongoReadOnly } from '@ext/dialect-mongodb/shared/mongoConfig';
import type { MongoChangesTabPayload } from '../collectionTabs';
import {
  READ_ONLY_SUFFIX,
  transferCollectionItems,
  transferDatabaseItems
} from '../transfer/menuItems';
import { openNewCollection } from './newCollection.store';

const ICON_SIZE = 14;

const loadActions = () => import('./collectionActions');

function changeItem(
  isReadOnly: boolean,
  item: { label: string; icon: MenuItem['icon']; danger?: boolean; onClick: () => unknown }
): MenuItem {
  return {
    ...item,
    label: isReadOnly ? `${item.label}${READ_ONLY_SUFFIX}` : item.label,
    danger: item.danger && !isReadOnly,
    disabled: isReadOnly,
    // The promise goes back to the launcher, which waits for what the action asks.
    onClick: () => (isReadOnly ? undefined : item.onClick())
  };
}

function watchItem(ref: MongoChangesTabPayload): MenuItem {
  return {
    label: 'Watch Changes',
    icon: <Radio size={ICON_SIZE} />,
    onClick: async () => void (await loadActions()).watchChanges(ref)
  };
}

export function mongoCollectionItems({
  deps,
  kind,
  database,
  itemName: collection
}: OwnItemsContext): OwnMenuItems {
  const { connectionId, config } = deps;
  const ref = { connectionId, database, collection };
  const isReadOnly = isMongoReadOnly(config);
  const isView = kind === 'view';
  const productionName = config?.environment === 'production' ? config.name : undefined;

  const actions: MenuItem[] = [
    {
      label: 'Schema',
      icon: <ListTree size={ICON_SIZE} />,
      onClick: async () => void (await loadActions()).openSchema(ref)
    },
    {
      label: 'Pipeline',
      icon: <Layers size={ICON_SIZE} />,
      onClick: async () => void (await loadActions()).openPipeline(ref)
    }
  ];
  const dropItem = changeItem(isReadOnly, {
    label: isView ? 'Drop View' : 'Drop Collection',
    icon: <TrashIcon />,
    danger: true,
    onClick: async () => {
      const { dropCollection } = await loadActions();
      const isGone = await dropCollection(ref, { isView, productionName });
      if (isGone) await deps.refreshDatabase(database);
    }
  });
  // A view has no indexes of its own, and the server renames no view.
  const transfers = transferCollectionItems(ref, { isView, isReadOnly });
  if (isView) return { actions, transfers, changes: [dropItem] };
  actions.push({
    label: 'Indexes',
    icon: <ListOrdered size={ICON_SIZE} />,
    onClick: async () => void (await loadActions()).openIndexes(ref)
  });
  actions.push(watchItem(ref));
  const renameItem = changeItem(isReadOnly, {
    label: 'Rename Collection…',
    icon: <EditIcon />,
    onClick: async () => {
      const { renameCollection } = await loadActions();
      if (await renameCollection(ref)) await deps.refreshDatabase(database);
    }
  });
  return { actions, transfers, changes: [renameItem, dropItem] };
}

export function mongoDatabaseItems({ deps, database }: DatabaseMenuContext): MenuItem[] {
  const { connectionId, config } = deps;
  const isReadOnly = isMongoReadOnly(config);
  const isSystem = mongoSystemDatabases.includes(database);
  const items: MenuItem[] = [
    { divider: true },
    {
      // Of the whole connection: the host has no menu of a pack's own there.
      label: 'Topology',
      icon: <Network size={ICON_SIZE} />,
      onClick: async () => {
        const { openTopologyTab } = await import('../topology/topologyTabKind');
        openTopologyTab(connectionId, database);
      }
    },
    // The server refuses to watch its own databases.
    ...(isSystem ? [] : [watchItem({ connectionId, database })]),
    {
      label: 'Insights',
      icon: <Activity size={ICON_SIZE} />,
      onClick: async () => {
        const { MONGO_INSIGHTS_TAB_KIND, openServerTab } =
          await import('../insights/insightsTabKinds');
        openServerTab(MONGO_INSIGHTS_TAB_KIND, connectionId, database);
      }
    },
    {
      label: 'Logs & Queries',
      icon: <ScrollText size={ICON_SIZE} />,
      onClick: async () => {
        const { MONGO_LOGS_TAB_KIND, openServerTab } = await import('../insights/insightsTabKinds');
        openServerTab(MONGO_LOGS_TAB_KIND, connectionId, database);
      }
    },
    changeItem(isReadOnly, {
      label: 'New Collection…',
      icon: <PlusIcon />,
      onClick: () =>
        openNewCollection({
          connectionId,
          database,
          onCreated: () => deps.refreshDatabase(database)
        })
    }),
    ...transferDatabaseItems({ connectionId, database }, isReadOnly)
  ];
  if (isSystem) return items;
  return [
    ...items,
    changeItem(isReadOnly, {
      label: 'Drop Database',
      icon: <TrashIcon />,
      danger: true,
      onClick: async () => {
        const { confirmAndDropDatabase } = await import('@host/renderer/schemaObjects');
        await confirmAndDropDatabase(connectionId, database);
      }
    })
  ];
}
