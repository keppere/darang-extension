import { isPrimaryModifier, type KeyInput } from '@ext/whiteboard/renderer/core/editorContext';

interface ParsedShortcut {
  mod: boolean;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
  alt: boolean;
  key: string;
}

const NAMED_KEY_ALIASES: Record<string, string> = {
  space: ' ',
  esc: 'escape',
  del: 'delete'
};

function parseShortcut(shortcut: string): ParsedShortcut | null {
  const parts = shortcut
    .split('+')
    .map(p => p.trim())
    .filter(p => p.length > 0);
  if (parts.length === 0) return null;

  let mod = false;
  let ctrl = false;
  let meta = false;
  let shift = false;
  let alt = false;
  let keyToken = '';

  for (let i = 0; i < parts.length; i += 1) {
    const token = parts[i];
    const lower = token.toLowerCase();
    if (i < parts.length - 1) {
      if (lower === 'mod') mod = true;
      else if (lower === 'ctrl' || lower === 'control') ctrl = true;
      else if (lower === 'meta' || lower === 'cmd' || lower === 'command') meta = true;
      else if (lower === 'shift') shift = true;
      else if (lower === 'alt' || lower === 'option') alt = true;
      else return null;
    } else {
      keyToken = NAMED_KEY_ALIASES[lower] ?? lower;
    }
  }

  return keyToken ? { mod, ctrl, meta, shift, alt, key: keyToken } : null;
}

function keyMatchesToken(input: KeyInput, token: string): boolean {
  const inputKey = input.key.toLowerCase();
  if (inputKey === token) return true;

  if (token.length === 1 && token >= '0' && token <= '9') {
    return input.code === `Digit${token}` || input.code === `Numpad${token}`;
  }

  if (token.length === 1 && token >= 'a' && token <= 'z') {
    return input.code === `Key${token.toUpperCase()}`;
  }

  if (token === ' ') {
    return input.code === 'Space';
  }

  // Match shifted bracket keys on US layouts where Shift+[ / Shift+] report '{' / '}'.
  if (token === '[') {
    return input.code === 'BracketLeft' || input.key === '{';
  }

  if (token === ']') {
    return input.code === 'BracketRight' || input.key === '}';
  }

  return false;
}

function matchSingleShortcut(input: KeyInput, shortcut: string): boolean {
  const parsed = parseShortcut(shortcut);
  if (!parsed) return false;

  const { modifiers } = input;
  if (modifiers.shift !== parsed.shift) return false;
  if (modifiers.alt !== parsed.alt) return false;

  if (parsed.mod) {
    if (!isPrimaryModifier(modifiers)) return false;
  } else if (parsed.ctrl || parsed.meta) {
    if (modifiers.ctrl !== parsed.ctrl || modifiers.meta !== parsed.meta) return false;
  } else if (modifiers.ctrl || modifiers.meta) {
    return false;
  }

  return keyMatchesToken(input, parsed.key);
}

/** Return true if `input` matches any shortcut descriptor (e.g. `'Mod+Z'`, `'Shift+1'`, `'v'`). */
export function matchShortcut(input: KeyInput, shortcuts: readonly string[] | undefined): boolean {
  if (!shortcuts || shortcuts.length === 0) return false;
  return shortcuts.some(shortcut => matchSingleShortcut(input, shortcut));
}

/** Format a shortcut descriptor for human-readable tooltip display. */
export function formatShortcut(shortcut: string, isMac = false): string {
  return shortcut
    .split('+')
    .map(part => {
      const lower = part.trim().toLowerCase();
      if (lower === 'mod') return isMac ? 'Cmd' : 'Ctrl';
      if (part.length === 1) return part.toUpperCase();
      return part;
    })
    .join('+');
}
