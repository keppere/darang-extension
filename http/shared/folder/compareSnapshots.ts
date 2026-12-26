import { isSameJson } from '@ext/http/shared/collectionDocument';
import type { FolderChange } from './folder.types';
import { longestRising } from './order';
import { childrenOf, COLLECTION_KEY, labelOf, parentOf, type Snapshot } from './snapshot';
import type { JsonRecord } from './yamlText';

export function withoutParent(item: JsonRecord): JsonRecord {
  const { parentId: _parentId, ...rest } = item;
  return rest;
}

/** The items that stand elsewhere among those that were there before. As few as explain the new order. */
function reordered(before: Snapshot, after: Snapshot): Set<string> {
  const moved = new Set<string>();
  const previous = childrenOf(before.items);
  for (const [parent, ids] of childrenOf(after.items)) {
    const positions = new Map(previous.get(parent)?.map((id, position) => [id, position]));
    const stayed = ids.filter(id => positions.has(id));
    const inPlace = longestRising(stayed.map(id => positions.get(id)));
    stayed.forEach((id, at) => {
      if (!inPlace.has(at)) moved.add(id);
    });
  }
  return moved;
}

/** What has to happen to `before` to make it `after`. */
export function compareSnapshots(before: Snapshot, after: Snapshot): FolderChange[] {
  const changes: FolderChange[] = [];
  if (!isSameJson(before.header, after.header)) {
    changes.push({
      change: Object.keys(before.header).length === 0 ? 'added' : 'changed',
      label: labelOf(after, COLLECTION_KEY)
    });
  }
  const moved = reordered(before, after);
  for (const [id, item] of after.items) {
    const old = before.items.get(id);
    const label = labelOf(after, id);
    if (!old) changes.push({ change: 'added', label });
    else if (!isSameJson(withoutParent(old), withoutParent(item))) {
      changes.push({ change: 'changed', label });
    } else if (parentOf(old) !== parentOf(item) || moved.has(id)) {
      changes.push({ change: 'moved', label });
    }
  }
  for (const id of before.items.keys()) {
    if (!after.items.has(id)) changes.push({ change: 'removed', label: labelOf(before, id) });
  }
  return changes;
}
