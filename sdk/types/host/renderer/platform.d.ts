declare const isMac: boolean;
/**
 * Returns the OS-specific shortcut string for a given key combo.
 * E.g., getShortcut('Ctrl+Enter') -> '⌘Enter' on Mac, 'Ctrl+Enter' on Windows.
 * Supports basic modifiers: Ctrl, Shift, Alt.
 */
declare function getShortcut(shortcut: string): string;

/** True when a DOM text field, contentEditable surface or Monaco editor currently holds focus. */
declare function isDomTextInputFocused(activeEl?: Element | null): boolean;

/** "12.3 MB": 1024-based but labelled KB/MB/GB, as the results grid shows a BLOB's size. Same rounding as {@link formatBytes}. */
declare function formatBytesKB(bytes: number): string;

export { formatBytesKB, getShortcut, isDomTextInputFocused, isMac };
