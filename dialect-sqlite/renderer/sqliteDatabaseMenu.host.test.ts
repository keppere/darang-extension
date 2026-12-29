import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseMenuContext } from '@host/renderer/explorerMenus';
import { sqliteDatabaseMenuItems } from './sqliteDatabaseMenu';

const importTabularFile = vi.fn();
vi.mock('@host/renderer/files', () => ({ showOpenFileDialog: async () => '/data/im.csv' }));
vi.mock('@host/renderer/databaseFiles', () => ({
  importTabularFile: (request: unknown) => importTabularFile(request)
}));

const dialog = {
  dialogs: [],
  prompt: vi.fn(),
  confirm: vi.fn(),
  alert: vi.fn(),
  choice: vi.fn(),
  select: vi.fn(),
  closeDialog: vi.fn()
};
const imported = { inserted: 2, total: 2, columns: [], errors: [] };

async function importCsv(): Promise<void> {
  const deps: Partial<DatabaseMenuContext['deps']> = {
    connectionId: 'c',
    dialog,
    refreshDatabase: vi.fn(),
    attachedSchemaFor: () => 'main'
  };
  const items = sqliteDatabaseMenuItems({
    deps: deps as DatabaseMenuContext['deps'],
    database: 'own',
    isReadOnly: false,
    readOnlySuffix: ''
  } as DatabaseMenuContext);
  const item = items.find(entry => 'label' in entry && entry.label === 'Import CSV / JSON…');
  if (!item || !('onClick' in item)) throw new Error('no import item');
  await item.onClick?.();
}

describe('importing a file from the database menu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dialog.prompt.mockResolvedValue('im');
  });

  it('asks whether to append when the table is there', async () => {
    importTabularFile.mockRejectedValueOnce(new Error('table "im" already exists'));
    importTabularFile.mockResolvedValueOnce(imported);
    dialog.confirm.mockResolvedValue(true);
    await importCsv();
    expect(importTabularFile.mock.calls.map(([request]) => request.mode)).toEqual([
      'create',
      'append'
    ]);
    expect(dialog.alert).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Import complete' })
    );
  });

  it('leaves the table alone when the answer is no', async () => {
    importTabularFile.mockRejectedValueOnce(new Error('table "im" already exists'));
    dialog.confirm.mockResolvedValue(false);
    await importCsv();
    expect(importTabularFile).toHaveBeenCalledTimes(1);
    expect(dialog.alert).not.toHaveBeenCalled();
  });

  it('shows any other error', async () => {
    importTabularFile.mockRejectedValueOnce(new Error('disk full'));
    await importCsv();
    expect(dialog.confirm).not.toHaveBeenCalled();
    expect(dialog.alert).toHaveBeenCalledWith({ title: 'Import failed', message: 'disk full' });
  });
});
