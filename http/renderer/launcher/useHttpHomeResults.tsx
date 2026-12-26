import { useEffect, useMemo } from 'react';
import { History, Plus, Send } from 'lucide-react';
import { useScopedCloudDocuments } from '@host/renderer/cloudDocuments';
import type { LauncherKindResult } from '@host/renderer/launcherKinds';
import { COLLECTION_TYPE } from '@ext/http/shared/collectionDocument';
import { openRequestTab } from '../collections/collectionTabs';
import { openHistoryTab } from '../history/openHistoryTab';
import { openScratch } from '../request/scratch';
import { copyText } from '../response/copyText';
import { findRequests, indexRequests, useRequestIndex, type IndexedRequest } from './requestIndex';

const SECTION = 'API Client';
const ICON_PX = 13;

function commandResult(
  title: string,
  detail: string,
  icon: LauncherKindResult['icon'],
  open: () => void
): LauncherKindResult {
  const menu = () => [{ label: 'Open', onClick: open }];
  return { key: `http:${title}`, section: SECTION, icon, title, badge: 'http', detail, open, menu };
}

const COMMANDS = [
  commandResult(
    'New API request',
    'In no collection',
    <Plus size={ICON_PX} />,
    () => void openScratch()
  ),
  commandResult('API history', 'Requests sent from this device', <History size={ICON_PX} />, () =>
    openHistoryTab()
  )
];

/** Every typed word begins one of the title's. */
function isTyped({ title }: LauncherKindResult, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  // Also found by the name of what it sends.
  const titleWords = `${title} http`.toLowerCase().split(' ');
  return (
    query.trim().length > 1 && words.every(word => titleWords.some(other => other.startsWith(word)))
  );
}

function requestResult(request: IndexedRequest, collectionName: string): LauncherKindResult {
  const { collectionId, requestId, name, method, url } = request;
  const open = () => openRequestTab(collectionId, requestId);
  return {
    key: `http:${collectionId}/${requestId}`,
    section: SECTION,
    icon: <Send size={ICON_PX} />,
    title: name,
    badge: method,
    detail: [collectionName, url].filter(Boolean).join(' / '),
    open,
    menu: () => [
      { label: 'Open', onClick: open },
      { label: 'Copy URL', onClick: () => void copyText(url) }
    ]
  };
}

/** The requests of the saved collections, and the ways to a new or an earlier one. Nothing is read before a query. */
export function useHttpHomeResults(query: string): LauncherKindResult[] {
  const documents = useScopedCloudDocuments();
  const collections = useMemo(
    () => documents.filter(({ type }) => type === COLLECTION_TYPE),
    [documents]
  );
  const index = useRequestIndex();
  const isSearching = query.trim() !== '';
  useEffect(() => {
    if (isSearching) void indexRequests(collections);
  }, [isSearching, collections]);
  return useMemo(() => {
    if (!isSearching) return [];
    const names = new Map(collections.map(({ id, name }) => [id, name]));
    return [
      ...findRequests(index, [...names.keys()], query).map(request =>
        requestResult(request, names.get(request.collectionId) ?? '')
      ),
      ...COMMANDS.filter(command => isTyped(command, query))
    ];
  }, [isSearching, collections, index, query]);
}
