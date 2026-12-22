import { createElement } from 'react';
import type { Editor, Range } from '@tiptap/core';
import {
  canColorBlock,
  dispatchIsolatedBlockTransaction,
  resolveEnclosingBlock
} from '@ext/notebook/renderer/blockActions';
import { NOTE_COLORS, type NoteColorId } from '@ext/notebook/renderer/noteColors';
import { recordRecentNoteColor } from '@ext/notebook/renderer/noteColorHistory';
import type { SlashCommandItem } from '@ext/notebook/renderer/SlashMenu';

export const COLOR_SLASH_COMMANDS: readonly SlashCommandItem[] = [];

type ColorSlashEntry = SlashCommandItem & {
  matchTokens: readonly string[];
  requiresMultiTokenMatch?: boolean;
};

function applyBlockColorSlashCommand(
  editor: Editor,
  range: Range,
  kind: 'text' | 'background' | 'reset-all',
  color: NoteColorId | null
): void {
  const { state } = editor;
  let tr = state.tr.delete(range.from, range.to).setMeta('skipTrailingNode', true);
  const enclosing = resolveEnclosingBlock(tr.doc, range.from);
  const target = enclosing?.target;
  if (target && canColorBlock(target.node)) {
    const nextAttrs =
      kind === 'reset-all'
        ? { ...target.node.attrs, blockTextColor: null, blockBackground: null }
        : kind === 'text'
          ? { ...target.node.attrs, blockTextColor: color }
          : { ...target.node.attrs, blockBackground: color };
    tr = tr.setNodeMarkup(target.pos, undefined, nextAttrs);
  }
  dispatchIsolatedBlockTransaction(editor, tr);
  if (color !== null && (kind === 'text' || kind === 'background')) {
    recordRecentNoteColor({ kind, color });
  }
}

function buildAllColorSlashEntries(): ColorSlashEntry[] {
  const defaultAll: ColorSlashEntry = {
    id: 'color-default',
    title: 'Default color',
    description: 'Reset text & background color',
    keywords: ['default', 'color', 'colour', 'clear', 'reset', 'remove'],
    matchTokens: ['default', 'color', 'colour', 'clear', 'reset', 'remove'],
    icon: createElement('span', { className: 'text-text-primary text-xs font-semibold' }, 'A'),
    command: (editor, range) => applyBlockColorSlashCommand(editor, range, 'reset-all', null)
  };

  const defaultText: ColorSlashEntry = {
    id: 'color-text-default',
    title: 'Default text',
    description: 'Reset block text color',
    keywords: ['default', 'text', 'color', 'colour', 'reset'],
    matchTokens: ['default', 'text', 'color', 'colour', 'reset'],
    requiresMultiTokenMatch: true,
    icon: createElement('span', { className: 'text-text-primary text-xs font-semibold' }, 'A'),
    command: (editor, range) => applyBlockColorSlashCommand(editor, range, 'text', null)
  };

  const defaultBg: ColorSlashEntry = {
    id: 'color-bg-default',
    title: 'Default background',
    description: 'Reset block background color',
    keywords: ['default', 'background', 'bg', 'color', 'colour', 'reset'],
    matchTokens: ['default', 'background', 'bg', 'color', 'colour', 'reset'],
    requiresMultiTokenMatch: true,
    icon: createElement('span', { className: 'text-text-primary text-xs font-semibold' }, 'A'),
    command: (editor, range) => applyBlockColorSlashCommand(editor, range, 'background', null)
  };

  const textEntries: ColorSlashEntry[] = NOTE_COLORS.map(meta => ({
    id: `color-text-${meta.id}`,
    title: meta.label,
    description: 'Block text color',
    keywords: [meta.id, 'color', 'colour', 'text'],
    matchTokens: [meta.id, meta.label.toLowerCase(), 'color', 'colour', 'text'],
    icon: createElement(
      'span',
      {
        'data-note-swatch': meta.id,
        className: 'notebook-color-swatch-text text-xs font-semibold'
      },
      'A'
    ),
    command: (editor, range) => applyBlockColorSlashCommand(editor, range, 'text', meta.id)
  }));

  const bgEntries: ColorSlashEntry[] = NOTE_COLORS.map(meta => ({
    id: `color-bg-${meta.id}`,
    title: `${meta.label} background`,
    description: 'Block background color',
    keywords: [meta.id, 'background', 'bg', 'highlight', 'color', 'colour'],
    matchTokens: [
      meta.id,
      meta.label.toLowerCase(),
      'background',
      'bg',
      'highlight',
      'color',
      'colour'
    ],
    icon: createElement(
      'span',
      {
        'data-note-swatch': meta.id,
        className:
          'notebook-color-swatch-bg flex h-4 w-4 items-center justify-center rounded-sm text-[11px] font-semibold'
      },
      'A'
    ),
    command: (editor, range) => applyBlockColorSlashCommand(editor, range, 'background', meta.id)
  }));

  // Keep Default first, then pair each colour's text + background so `/red` shows Red before Red background.
  const paired: ColorSlashEntry[] = [defaultAll, defaultText, defaultBg];
  for (let i = 0; i < NOTE_COLORS.length; i += 1) {
    paired.push(textEntries[i], bgEntries[i]);
  }
  return paired;
}

const ALL_COLOR_SLASH_ENTRIES = buildAllColorSlashEntries();

/**
 * Return matching block colour slash commands only when the user has typed a non-empty query after `/`.
 * Prevents the unfiltered `/` menu from growing by 20+ colour rows.
 */
export function filterColorSlashCommands(
  query: string,
  editor?: Editor | null
): SlashCommandItem[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];

  if (editor) {
    const target = resolveEnclosingBlock(editor.state.doc, editor.state.selection.from)?.target;
    if (target && !canColorBlock(target.node)) return [];
  }

  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];

  // Keep `/text` focused on the plain Paragraph command unless combined with a colour/default token.
  if (tokens.length === 1 && tokens[0] === 'text') return [];

  return ALL_COLOR_SLASH_ENTRIES.filter(entry => {
    if (entry.requiresMultiTokenMatch && tokens.length < 2) return false;
    return tokens.every(token => entry.matchTokens.some(candidate => candidate.includes(token)));
  });
}
