import { hostDialogs, writeHostClipboardText } from '@host/renderer/uiState';

/** Resolves to whether it was copied. When it was not, the user has been told. */
export async function copyText(text: string): Promise<boolean> {
  const { success, error } = await writeHostClipboardText(text);
  if (!success) {
    await hostDialogs.alert({ title: 'Nothing was copied', message: error ?? 'Try again.' });
  }
  return success;
}
