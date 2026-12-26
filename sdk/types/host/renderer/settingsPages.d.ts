import { ComponentType } from 'react';

interface SettingBase {
    /** Stable id of the setting. */
    id: string;
    /** The modal page it is listed on: an app page (`SettingsPageId`), or an installed kind's settings page. */
    page: string;
    /** The heading inside that page; settings without one sit at the top. */
    group?: string;
    title: string;
    description?: string;
    /** Extra words the Settings search matches ("dark" → Theme). */
    keywords?: readonly string[];
}
/**
 * Where a setting's value actually lives. An adapter rather than a store, so a
 * setting can stay in whichever store already owns it — the theme in
 * `ui.store`, new values in `settings.store` — and the Settings window never
 * needs to know which.
 */
interface SettingSource<T> {
    read: () => T;
    write: (value: T) => void;
    /** Call `onChange` whenever the value may have changed; return an unsubscribe. */
    subscribe: (onChange: () => void) => () => void;
}
interface SettingOption {
    value: string;
    label: string;
}
/** A choice from a fixed list. */
interface EnumSetting extends SettingBase, SettingSource<string> {
    kind: 'enum';
    options: readonly SettingOption[];
    defaultValue: string;
    /**
     * How the modal draws it. Left out, exactly `on`/`off` options become a
     * switch, two or three options a segmented control, anything else a select.
     * The launcher ignores it.
     */
    control?: 'toggle' | 'segmented' | 'select';
}
/** A one-shot command listed among the settings, like "Reset pinned apps". */
interface ActionSetting extends SettingBase {
    kind: 'action';
    run: () => void;
    /** Shown in the HUD once it has run. */
    doneMessage: string;
}
/**
 * A keyboard shortcut (`shortcut.ts`) — the Settings window records the next
 * chord pressed on Enter.
 */
interface ShortcutSetting extends SettingBase, SettingSource<string> {
    kind: 'shortcut';
    defaultValue: string;
}
/** The settings that hold a value, as opposed to one-shot actions. */
type ValueSetting = EnumSetting | ShortcutSetting;
type SettingDefinition = ValueSetting | ActionSetting;

/** A setting on an extension's page: a core `SettingDefinition`, minus the page it is on. */
type ExtensionSetting = SettingDefinition extends infer D ? D extends SettingDefinition ? Omit<D, 'page'> : never : never;
type SettingsPageIcon = ComponentType<{
    size?: number;
    className?: string;
}>;
/**
 * A page a connection kind adds to the Settings window, after the app's pages (`KindRendererPack.settingsPages`). A
 * `component` page's `Component` is `lazy`, so the pack loads without the page's code.
 */
interface SettingsPageDef<Id extends string = string> {
    id: Id;
    title: string;
    /** The heading it is listed under. */
    group: string;
    icon: SettingsPageIcon;
    intro: string;
    /** What the Settings search matches for the page's own content. */
    terms: readonly string[];
    /** Its own content, or a list of settings the window draws (and searches, and resets) like the app's. */
    content: {
        kind: 'component';
        Component: ComponentType;
    } | {
        kind: 'settings';
        settings: readonly ExtensionSetting[];
    };
}

export type { ExtensionSetting, SettingsPageDef, SettingsPageIcon };
