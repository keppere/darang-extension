import { ITheme } from '@xterm/xterm';
import { b as TerminalCtrlC, c as TerminalPasteGuard, T as TerminalClickToMoveCursor } from '../../chunks/settings.store-BhdkMyw6.js';
import { DbEnvironment } from '@shared/types/connection.types';
import * as React from 'react';
import { SearchAddon } from '@xterm/addon-search';
import 'zustand';

/**
 * The terminal's colours, read from the `--color-term-*` tokens.
 *
 * xterm.js takes concrete colours, not `var(--x)`, so each token is resolved
 * against `el` (the terminal's own container, so an accent scope applies).
 * Call again when the app theme changes.
 */
declare function terminalTheme(el?: HTMLElement | null): ITheme;
/** The monospace font stack the rest of the app uses for code. */
declare function terminalFontFamily(el?: HTMLElement | null): string;

/**
 * What a key press in a terminal should do:
 * - `pass`: xterm turns it into input for the remote shell (the default —
 *   Ctrl+C must reach the shell as ^C, Ctrl+R/W/D/L as themselves).
 * - `copy` / `paste`: the terminal handles the clipboard; nothing is sent.
 * - `find`: open the terminal's search bar.
 * - `app`: an app-wide shortcut (the launcher) — the shell must not see it,
 *   and it has to bubble on to the app.
 */
type TerminalKeyAction = 'pass' | 'copy' | 'paste' | 'find' | 'app';
interface TerminalKeyContext {
    isMac: boolean;
    ctrlC: TerminalCtrlC;
    hasSelection: boolean;
    /** True when the press is one of the user's app-wide shortcuts. */
    isAppShortcut: boolean;
}
type KeyLike = Pick<KeyboardEvent, 'type' | 'code' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>;
declare function terminalKeyAction(e: KeyLike, ctx: TerminalKeyContext): TerminalKeyAction;
/**
 * A window title a remote program set (OSC 0/2), made safe to show as a tab
 * label: control characters stripped, whitespace collapsed, length capped.
 * Remote output is untrusted — it must not be able to spoof or bloat the UI.
 */
declare function sanitizeTerminalTitle(title: string, max?: number): string;
/**
 * A terminal tab's title: its own name ("Terminal 2") — so several terminals
 * on a host stay tell-apart-able — then what the shell says it's doing. The
 * usual bash title ("ada@web01: ~/app") repeats the user and host the
 * sidebar section already shows, so only its folder part is kept.
 */
declare function terminalTabTitle(base: string, shellTitle: string): string;

/** The lines a paste would type, ignoring the one trailing newline most copies end with. */
declare function pastedLines(text: string): string[];
/**
 * Whether a paste should be confirmed first. A pasted line break is an Enter:
 * several lines run as several commands, and even one line copied with its
 * trailing newline runs the moment it lands — the classic way to run
 * something by accident on the wrong server. So the guard asks for any paste
 * containing a line break on production hosts by default (the advisory
 * environment tag), or always, or never.
 */
declare function pasteNeedsConfirm(text: string, guard: TerminalPasteGuard, environment: DbEnvironment | undefined): boolean;
/** The start of a paste, for the confirmation dialog. */
declare function pastePreview(text: string, maxLines?: number, maxChars?: number): string;
/** The paste without its unsafe control characters, and how many were removed. */
declare function sanitizePaste(text: string): {
    text: string;
    removed: number;
};

interface CursorClickCell {
    getWidth(): number;
    getChars(): string;
}
interface CursorClickLine {
    readonly isWrapped: boolean;
    readonly length: number;
    getCell(x: number): CursorClickCell | undefined;
}
interface CursorClickBuffer {
    readonly type: 'normal' | 'alternate';
    readonly cursorX: number;
    readonly cursorY: number;
    readonly viewportY: number;
    readonly baseY: number;
    readonly length: number;
    getLine(y: number): CursorClickLine | undefined;
}
interface CursorClickTerminal {
    readonly cols: number;
    readonly rows: number;
    readonly buffer: {
        readonly active: CursorClickBuffer;
    };
    readonly modes?: {
        readonly applicationCursorKeysMode?: boolean;
        readonly mouseTrackingMode?: string;
    };
    hasSelection(): boolean;
}
/**
 * Move the shell cursor when the user plain-clicks inside the active command
 * line (without dragging or clearing an existing selection). Returns a cleanup
 * function.
 */
declare function attachCursorClick(term: CursorClickTerminal, container: HTMLElement, getState: () => {
    mode: TerminalClickToMoveCursor;
    canSend: boolean;
}, send: (data: string) => void): () => void;

/**
 * Search the terminal's scrollback. Enter finds the next match, Shift+Enter the
 * previous; Escape closes. Matches are selected, so Copy works on them.
 */
declare function TerminalFindBar({ search, onClose }: {
    search: SearchAddon | null;
    onClose: () => void;
}): React.JSX.Element;

export { TerminalFindBar, attachCursorClick, pasteNeedsConfirm, pastePreview, pastedLines, sanitizePaste, sanitizeTerminalTitle, terminalFontFamily, terminalKeyAction, terminalTabTitle, terminalTheme };
