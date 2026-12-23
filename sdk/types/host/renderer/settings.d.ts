export { S as SETTINGS_DEFAULTS, a as SettingsValues, u as useSettingsStore } from '../../chunks/settings.store-BhdkMyw6.js';
import 'zustand';

/** Does this key press match `shortcut` — exactly these modifiers, this key? */
declare function matchesShortcut(e: KeyboardEvent, shortcut: string): boolean;

export { matchesShortcut };
