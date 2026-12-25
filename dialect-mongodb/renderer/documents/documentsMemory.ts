import type { DocumentsSettings } from './documentsState';

/**
 * What each open Documents tab was showing. The app unmounts tabs that were not used for a while; one that comes back
 * reads its page again with the same query. In memory only: a filter can hold personal data, so it is not saved.
 */
const settingsByTab = new Map<string, DocumentsSettings>();

export function rememberedSettings(tabId: string): DocumentsSettings | undefined {
  return settingsByTab.get(tabId);
}

export function rememberSettings(tabId: string, settings: DocumentsSettings): void {
  settingsByTab.set(tabId, settings);
}

export function forgetSettings(tabId: string): void {
  settingsByTab.delete(tabId);
}
