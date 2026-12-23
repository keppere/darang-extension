// ──────────────────────────────────────────────
// The settings the assistant may change (`set_setting`): plain UI preferences, listed one by one.
//
// An explicit list, not a rule over the Settings window's definitions: a setting added there later is
// out of reach until someone decides it belongs here. What is deliberately NOT here:
//  - the Security, Account, AI and Updates pages, the master key and anything that stores a credential;
//  - the safeguards the user switched on (`confirmDestructive`, `terminalConfirmClose`,
//    `terminalPasteGuard`): the assistant must not be able to turn off the question that guards it;
//  - keyboard shortcuts and the one-shot actions (reset, known hosts, import).
//
// The main process writes these lines into the prompt (it cannot import the renderer's definitions);
// the renderer's handler checks a value against the real definition's options, and a test keeps the two
// in step (`settingsTool.test.ts`).
// ──────────────────────────────────────────────

import { installedKinds, memoByKinds } from '@host/shared/kinds/registry';

export interface AiSettableSetting {
  id: string;
  /** The Settings page that lists it. */
  page: string;
  title: string;
  /** The values it takes, or `null` when the list is too long to print (see `hint`). */
  values: readonly string[] | null;
  /** For a setting with no short list of values: what a valid one looks like. */
  hint?: string;
}

const onOff = ['on', 'off'] as const;

const CORE_AI_SETTABLE_SETTINGS: readonly AiSettableSetting[] = [
  { id: 'theme', page: 'general', title: 'Theme', values: ['system', 'light', 'dark-dimmed'] },
  { id: 'autoOpenSchema', page: 'general', title: 'Open the Schema tab', values: onOff },
  {
    id: 'keptTabs',
    page: 'general',
    title: 'Tabs kept open',
    values: ['4', '6', '8', '12', '16', '24']
  },
  {
    id: 'launcherRetention',
    page: 'launcher',
    title: 'Keep previous launcher search for (ms)',
    values: ['0', '10000', '30000', '60000', '300000', 'always']
  },
  {
    id: 'editorFontFamily',
    page: 'editor',
    title: 'Editor font family',
    values: ['jetbrains', 'fira', 'system']
  },
  {
    id: 'editorFontSize',
    page: 'editor',
    title: 'Editor font size',
    values: ['12', '13', '14', '15', '16']
  },
  { id: 'editorTabSize', page: 'editor', title: 'Editor tab size', values: ['2', '4', '8'] },
  { id: 'editorLineNumbers', page: 'editor', title: 'Editor line numbers', values: onOff },
  { id: 'editorMinimap', page: 'editor', title: 'Editor minimap', values: onOff },
  { id: 'editorWordWrap', page: 'editor', title: 'Editor word wrap', values: onOff },
  {
    id: 'temporalZone',
    page: 'results',
    title: 'Time zone for dates in results',
    values: null,
    hint: '"system" or an IANA zone such as "UTC" or "Europe/Madrid"'
  },
  {
    id: 'temporalInstantMode',
    page: 'results',
    title: 'Instant values',
    values: ['formatted', 'raw']
  },
  {
    id: 'temporalWallClockAs',
    page: 'results',
    title: 'Wall-clock columns',
    values: null,
    hint: '"as-is" or an IANA zone such as "UTC"'
  },
  {
    id: 'nullDisplay',
    page: 'results',
    title: 'Show NULL as',
    values: ['marked', 'plain', 'lower', 'empty']
  },
  {
    id: 'exportFormat',
    page: 'results',
    title: 'Default export format',
    values: ['excel', 'csv', 'delimited', 'sql', 'json', 'jsonl', 'markdown']
  },
  { id: 'exportTarget', page: 'results', title: 'Export to', values: ['clipboard', 'file'] },
  { id: 'exportIncludeColumns', page: 'results', title: 'Export column names', values: onOff },
  { id: 'exportUtf8Bom', page: 'results', title: 'Export UTF-8 BOM', values: onOff },
  { id: 'exportOpenAfter', page: 'results', title: 'Open exported file', values: onOff },
  {
    id: 'terminalCtrlC',
    page: 'terminal',
    title: 'Ctrl+C in a terminal',
    values: ['smart', 'interrupt']
  },
  {
    id: 'terminalFontSize',
    page: 'terminal',
    title: 'Terminal font size',
    values: ['11', '12', '13', '14', '15', '16', '18', '20']
  },
  {
    id: 'terminalCursorStyle',
    page: 'terminal',
    title: 'Terminal cursor',
    values: ['block', 'bar', 'underline']
  },
  { id: 'terminalCursorBlink', page: 'terminal', title: 'Blinking cursor', values: onOff },
  {
    id: 'terminalScrollback',
    page: 'terminal',
    title: 'Terminal scrollback (lines)',
    values: ['1000', '5000', '10000', '50000']
  },
  { id: 'terminalBell', page: 'terminal', title: 'Terminal bell', values: ['visual', 'none'] },
  {
    id: 'terminalRightClick',
    page: 'terminal',
    title: 'Right-click in a terminal',
    values: ['menu', 'paste']
  },
  {
    id: 'terminalCopyOnSelect',
    page: 'terminal',
    title: 'Copy on select',
    values: ['off', 'on']
  }
];

/** The app's settings, then the ones the installed kinds list on their own settings pages, in kind order. */
export const aiSettableSettings = memoByKinds((): readonly AiSettableSetting[] => [
  ...CORE_AI_SETTABLE_SETTINGS,
  ...installedKinds().flatMap(kind => kind.ai.settableSettings)
]);

const settingsById = memoByKinds(() => new Map(aiSettableSettings().map(s => [s.id, s])));

export const aiSettableSetting = (id: string): AiSettableSetting | undefined =>
  settingsById().get(id);
