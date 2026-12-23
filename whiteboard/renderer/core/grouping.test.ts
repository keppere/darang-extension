import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  type RectangleElement,
  type TextElement
} from '@ext/whiteboard/shared/format';
import {
  enterGroup,
  exitGroup,
  expandSelectionToGroups,
  getActiveGroupId,
  getGroupElements,
  getOutermostGroupId,
  getParentGroupId,
  groupElements,
  selectByGroup,
  ungroupElements
} from './grouping';

function makeRect(id: string, groupIds: string[] = []): RectangleElement {
  return {
    id,
    type: 'rectangle',
    x: 0,
    y: 0,
    width: 100,
    height: 60,
    angle: 0,
    seed: 1,
    groupIds,
    style: DEFAULT_ELEMENT_STYLE
  };
}

function makeLabel(id: string, containerId: string): TextElement {
  return {
    id,
    type: 'text',
    x: 10,
    y: 10,
    width: 80,
    height: 40,
    angle: 0,
    seed: 2,
    groupIds: [],
    style: DEFAULT_ELEMENT_STYLE,
    text: 'Label',
    font: 'normal',
    fontSize: 16,
    lineHeight: 1.25,
    align: 'center',
    verticalAlign: 'middle',
    autoResize: false,
    containerId
  };
}

describe('grouping helpers', () => {
  it('creates nested groups innermost-first and ungroups one level at a time', () => {
    const a = makeRect('a');
    const b = makeRect('b');
    const c = makeRect('c');
    const labelA = makeLabel('la', 'a');

    // Group a + b -> g1
    const g1 = groupElements([a, labelA, b, c], ['a', 'b'], 'g1');
    expect(g1.find(e => e.id === 'a')?.groupIds).toEqual(['g1']);
    expect(g1.find(e => e.id === 'b')?.groupIds).toEqual(['g1']);
    expect(g1.find(e => e.id === 'c')?.groupIds).toEqual([]);
    expect(g1.find(e => e.id === 'la')?.groupIds).toEqual([]);

    // Re-grouping an already unified single group is a no-op
    expect(groupElements(g1, ['a', 'b'], 'g_dup').map(e => e.groupIds)).toEqual(
      g1.map(e => e.groupIds)
    );

    // Group g1 (even via single representative 'a') + c -> g2 (outermost at the end)
    const g2 = groupElements(g1, ['a', 'c'], 'g2');
    expect(g2.find(e => e.id === 'a')?.groupIds).toEqual(['g1', 'g2']);
    expect(g2.find(e => e.id === 'b')?.groupIds).toEqual(['g1', 'g2']);
    expect(g2.find(e => e.id === 'c')?.groupIds).toEqual(['g2']);
    expect(getOutermostGroupId(g2.find(e => e.id === 'a')!)).toBe('g2');
    expect(getParentGroupId(g2, 'g1')).toBe('g2');
    expect(getParentGroupId(g2, 'g2')).toBeUndefined();
    expect(getGroupElements(g2, 'g1').map(e => e.id)).toEqual(['a', 'b']);

    // Ungroup dissolves g2 first, preserving g1
    const afterFirstUngroup = ungroupElements(g2, ['a', 'b', 'c']);
    expect(afterFirstUngroup.find(e => e.id === 'a')?.groupIds).toEqual(['g1']);
    expect(afterFirstUngroup.find(e => e.id === 'b')?.groupIds).toEqual(['g1']);
    expect(afterFirstUngroup.find(e => e.id === 'c')?.groupIds).toEqual([]);

    // Second ungroup dissolves g1
    const afterSecondUngroup = ungroupElements(afterFirstUngroup, ['a']);
    expect(afterSecondUngroup.find(e => e.id === 'a')?.groupIds).toEqual([]);
    expect(afterSecondUngroup.find(e => e.id === 'b')?.groupIds).toEqual([]);
  });

  it('creates nested subgroup directly inside editingGroupId', () => {
    const elements = [
      makeRect('a', ['g-outer']),
      makeRect('b', ['g-outer']),
      makeRect('c', ['g-outer'])
    ];
    const nested = groupElements(elements, ['a', 'b'], 'g-inner', { editingGroupId: 'g-outer' });
    expect(nested[0].groupIds).toEqual(['g-inner', 'g-outer']);
    expect(nested[1].groupIds).toEqual(['g-inner', 'g-outer']);
    expect(nested[2].groupIds).toEqual(['g-outer']);

    // Ungrouping inside editingGroupId dissolves only g-inner
    const ungrouped = ungroupElements(nested, ['a'], { editingGroupId: 'g-outer' });
    expect(ungrouped[0].groupIds).toEqual(['g-outer']);
    expect(ungrouped[1].groupIds).toEqual(['g-outer']);
  });

  it('supports selecting by group, subselecting, entering nested groups and stepping out', () => {
    const elements = [
      makeRect('a', ['g-inner', 'g-outer']),
      makeLabel('la', 'a'),
      makeRect('b', ['g-inner', 'g-outer']),
      makeRect('c', ['g-outer']),
      makeRect('d', ['g-other'])
    ];

    // At root: clicking a (or its label la) selects entire outermost group g-outer
    expect(selectByGroup(elements, 'a')).toEqual({
      selectedIds: ['a', 'b', 'c'],
      editingGroupId: undefined
    });
    expect(selectByGroup(elements, 'la')).toEqual({
      selectedIds: ['a', 'b', 'c'],
      editingGroupId: undefined
    });

    // Ctrl/Cmd+click subselects just 'a'
    expect(selectByGroup(elements, 'a', { subselect: true })).toEqual({
      selectedIds: ['a'],
      editingGroupId: undefined
    });

    // Double-click enters g-outer and selects g-inner [a, b]
    const level1 = enterGroup(elements, 'a');
    expect(level1).toEqual({
      entered: true,
      editingGroupId: 'g-outer',
      selectedIds: ['a', 'b']
    });
    expect(getActiveGroupId(elements[0], 'g-outer')).toBe('g-inner');
    expect(getActiveGroupId(elements[3], 'g-outer')).toBeUndefined();

    // Clicking c inside g-outer selects just c
    expect(selectByGroup(elements, 'c', { editingGroupId: 'g-outer' })).toEqual({
      selectedIds: ['c'],
      editingGroupId: 'g-outer'
    });

    // Second double-click enters g-inner and selects 'a' alone
    const level2 = enterGroup(elements, 'a', level1.editingGroupId);
    expect(level2).toEqual({
      entered: true,
      editingGroupId: 'g-inner',
      selectedIds: ['a']
    });

    // Third double-click cannot go deeper
    expect(enterGroup(elements, 'a', level2.editingGroupId).entered).toBe(false);

    // Clicking c while inside g-inner steps out to common ancestor g-outer
    expect(selectByGroup(elements, 'c', { editingGroupId: 'g-inner' })).toEqual({
      selectedIds: ['c'],
      editingGroupId: 'g-outer'
    });

    // Clicking d outside g-outer exits to root and selects g-other
    expect(selectByGroup(elements, 'd', { editingGroupId: 'g-inner' })).toEqual({
      selectedIds: ['d'],
      editingGroupId: undefined
    });

    expect(exitGroup(elements, 'g-inner')).toBe('g-outer');
    expect(exitGroup(elements, 'g-outer')).toBeUndefined();

    expect(expandSelectionToGroups(elements, ['a', 'd'])).toEqual(['a', 'b', 'c', 'd']);
  });

  it('resolves bound label ids to their container when grouping', () => {
    const r1 = makeRect('r1');
    const l1 = makeLabel('l1', 'r1');
    const r2 = makeRect('r2');

    const grouped = groupElements([r1, l1, r2], ['l1', 'r2'], 'g1');
    expect(grouped.find(e => e.id === 'r1')?.groupIds).toEqual(['g1']);
    expect(grouped.find(e => e.id === 'r2')?.groupIds).toEqual(['g1']);
    expect(grouped.find(e => e.id === 'l1')?.groupIds).toEqual([]);

    // Grouping a container together with its own label alone does not create a 1-item group
    const containerPlusOwnLabel = groupElements([r1, l1], ['r1', 'l1'], 'g-solo');
    expect(containerPlusOwnLabel.find(e => e.id === 'r1')?.groupIds).toEqual([]);
    expect(containerPlusOwnLabel.find(e => e.id === 'l1')?.groupIds).toEqual([]);
  });
});
