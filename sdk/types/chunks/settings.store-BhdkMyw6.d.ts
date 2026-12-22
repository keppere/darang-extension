import * as zustand from 'zustand';

/**
 * How long the launcher keeps the previous search after it closes, in ms, or
 * `'always'`. A string, not a number, so it is one of a fixed set of choices
 * rather than any value a hand-edited file could hold.
 */
declare const LAUNCHER_RETENTION_VALUES: readonly ["0", "10000", "30000", "60000", "300000", "always"];
type LauncherRetention = (typeof LAUNCHER_RETENTION_VALUES)[number];
/**
 * What Ctrl+C does in a terminal tab on Windows/Linux. `smart` (Windows
 * Terminal's rule): copy when text is selected, otherwise interrupt.
 * `interrupt`: always send ^C, copy with Ctrl+Shift+C.
 */
declare const TERMINAL_CTRL_C_VALUES: readonly ["smart", "interrupt"];
type TerminalCtrlC = (typeof TERMINAL_CTRL_C_VALUES)[number];
declare const ON_OFF: readonly ["on", "off"];
type OnOff = (typeof ON_OFF)[number];
declare const TERMINAL_FONT_SIZES: readonly ["11", "12", "13", "14", "15", "16", "18", "20"];
declare const TERMINAL_CURSOR_STYLES: readonly ["block", "bar", "underline"];
type TerminalCursorStyle = (typeof TERMINAL_CURSOR_STYLES)[number];
/** Lines each terminal keeps — also what a reattaching tab gets replayed. */
declare const TERMINAL_SCROLLBACK_VALUES: readonly ["1000", "5000", "10000", "50000"];
declare const TERMINAL_BELL_VALUES: readonly ["visual", "none"];
type TerminalBell = (typeof TERMINAL_BELL_VALUES)[number];
/** Right-click: the context menu, or PuTTY's paste. */
declare const TERMINAL_RIGHT_CLICK_VALUES: readonly ["menu", "paste"];
type TerminalRightClick = (typeof TERMINAL_RIGHT_CLICK_VALUES)[number];
/** Click-to-move-cursor: plain click on the prompt line, Alt+Click only, or off. */
declare const TERMINAL_CLICK_TO_MOVE_CURSOR_VALUES: readonly ["click", "alt", "off"];
type TerminalClickToMoveCursor = (typeof TERMINAL_CLICK_TO_MOVE_CURSOR_VALUES)[number];
/** When pasting several lines asks first — each line runs as a command. */
/** Seconds between the host monitor's samples. */
declare const SSH_MONITOR_INTERVAL_VALUES: readonly ["1", "2", "5", "10"];
declare const TERMINAL_PASTE_GUARD_VALUES: readonly ["production", "always", "never"];
type TerminalPasteGuard = (typeof TERMINAL_PASTE_GUARD_VALUES)[number];
/**
 * When the master key draws a warning: its rating (0 Very weak … 4 Strong) must be below this
 * number. `2` is the strength check's own "weak" verdict and what the app always did; `off`
 * never warns. The setting changes the warning only, not how strong the key is.
 */
declare const MASTER_KEY_WARNING_VALUES: readonly ["off", "1", "2", "3", "4"];
type MasterKeyWarning = (typeof MASTER_KEY_WARNING_VALUES)[number];
/**
 * How many tabs stay mounted at once, the active one and the most recently used (`useHotTabs`). A tab beyond them is built again when it
 * comes back (its state is kept, a live view is read again), so more is smoother and costs memory: every mounted editor, grid or watch.
 */
declare const KEPT_TABS_VALUES: readonly ["4", "6", "8", "12", "16", "24"];
/** Editor text: the font stack, size and indentation Monaco uses in every SQL and DSL editor. */
declare const EDITOR_FONT_FAMILIES: readonly ["jetbrains", "fira", "system"];
type EditorFontFamily = (typeof EDITOR_FONT_FAMILIES)[number];
declare const EDITOR_FONT_SIZES: readonly ["12", "13", "14", "15", "16"];
/** Monaco's own default; an indentation it detects in a document still wins. */
declare const EDITOR_TAB_SIZES: readonly ["2", "4", "8"];
/** How a NULL cell reads in the results grid. `marked` is the original `⌀ NULL`. */
declare const NULL_DISPLAY_VALUES: readonly ["marked", "plain", "lower", "empty"];
type NullDisplay = (typeof NULL_DISPLAY_VALUES)[number];
/** Where the grid export starts from, until a connection has its own saved choice. */
declare const EXPORT_FORMAT_VALUES: readonly ["excel", "csv", "delimited", "sql", "json", "jsonl", "markdown"];
type ExportFormat = (typeof EXPORT_FORMAT_VALUES)[number];
declare const EXPORT_TARGET_VALUES: readonly ["clipboard", "file"];
type ExportTarget = (typeof EXPORT_TARGET_VALUES)[number];
/** Every setting this store owns. Add a field here, a default and a validator below. */
interface SettingsValues {
    launcherRetention: LauncherRetention;
    /** Opens and closes the launcher, anywhere in the app (`shortcut.ts`). */
    launcherShortcut: string;
    /** Opens the actions panel while the launcher is open. */
    actionsShortcut: string;
    terminalCtrlC: TerminalCtrlC;
    /** Ask before closing a terminal tab whose remote session is still connected. */
    terminalConfirmClose: OnOff;
    terminalFontSize: (typeof TERMINAL_FONT_SIZES)[number];
    terminalCursorStyle: TerminalCursorStyle;
    terminalCursorBlink: OnOff;
    terminalScrollback: (typeof TERMINAL_SCROLLBACK_VALUES)[number];
    terminalBell: TerminalBell;
    terminalRightClick: TerminalRightClick;
    terminalCopyOnSelect: OnOff;
    terminalClickToMoveCursor: TerminalClickToMoveCursor;
    terminalPasteGuard: TerminalPasteGuard;
    sshMonitorInterval: (typeof SSH_MONITOR_INTERVAL_VALUES)[number];
    /** Ask before DROP, TRUNCATE and a DELETE/UPDATE with no WHERE. Production always asks. */
    confirmDestructive: OnOff;
    /** Databases have a sticky Schema tab that opens when they have no other tabs; off, none is added and such a database gets an empty query tab. */
    autoOpenSchema: OnOff;
    /** How many tabs stay mounted; the rest are built again when they come back. */
    keptTabs: (typeof KEPT_TABS_VALUES)[number];
    masterKeyWarning: MasterKeyWarning;
    /** New connections start with "ask for the password on connect" switched on. */
    askPasswordByDefault: OnOff;
    editorFontFamily: EditorFontFamily;
    editorFontSize: (typeof EDITOR_FONT_SIZES)[number];
    editorTabSize: (typeof EDITOR_TAB_SIZES)[number];
    editorLineNumbers: OnOff;
    editorMinimap: OnOff;
    editorWordWrap: OnOff;
    nullDisplay: NullDisplay;
    exportFormat: ExportFormat;
    exportTarget: ExportTarget;
    exportIncludeColumns: OnOff;
    exportUtf8Bom: OnOff;
    exportOpenAfter: OnOff;
}
declare const SETTINGS_DEFAULTS: SettingsValues;
interface SettingsStore extends SettingsValues {
    setSetting: <K extends keyof SettingsValues>(key: K, value: SettingsValues[K]) => void;
}
/**
 * App-wide settings that do not already live in another store. One persisted
 * blob, so the whole set can be read, validated and later synced as a unit.
 */
declare const useSettingsStore: zustand.UseBoundStore<zustand.StoreApi<SettingsStore>>;

export { SETTINGS_DEFAULTS as S, useSettingsStore as u };
export type { TerminalClickToMoveCursor as T, SettingsValues as a, TerminalCtrlC as b, TerminalPasteGuard as c };
