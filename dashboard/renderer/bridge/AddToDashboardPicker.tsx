import { LayoutDashboard, Plus } from 'lucide-react';
import type { DashboardWidget, DashboardWidgetType } from '@shared/types/query.types';
import { Dialog, Button } from '@host/renderer/ui';
import {
  focusHostTab,
  openHostCloudDocumentTab,
  openHostExtensionTab,
  useHostTabs,
  useScopedCloudDocuments
} from '@host/renderer/cloudDocuments';
import { promptHostDialog } from '@host/renderer/uiState';
import { useDashboardStore } from '@ext/dashboard/renderer/dashboard.store';
import { dashboardTabDocId } from '@ext/dashboard/renderer/dashboardTabRef';

interface AddToDashboardPickerProps {
  isOpen: boolean;
  onClose: () => void;
  /** Called once the widget has actually been added to a dashboard. */
  onAdded: () => void;
  seed: Partial<DashboardWidget> & { type: DashboardWidgetType };
}

export function AddToDashboardPicker({
  isOpen,
  onClose,
  onAdded,
  seed
}: AddToDashboardPickerProps) {
  const tabs = useHostTabs();
  const documents = useScopedCloudDocuments();

  if (!isOpen) return null;

  const openDashboardTabs = tabs.filter(t => t.extension?.kind === 'dashboard');
  const openCloudDocIds = new Set(
    openDashboardTabs.map(t => dashboardTabDocId(t)).filter((id): id is string => Boolean(id))
  );
  const savedDashboards = documents.filter(
    d => d.type === 'dashboard' && !openCloudDocIds.has(d.id)
  );

  const finish = (tabId: string) => {
    useDashboardStore.getState().addWidgetFromSource(tabId, seed);
    focusHostTab(tabId);
    onAdded();
  };

  const handleCreateNew = async () => {
    const name = await promptHostDialog({
      title: 'New Dashboard',
      message: 'Enter dashboard name:',
      promptPlaceholder: 'My Dashboard',
      confirmText: 'Create',
      cancelText: 'Cancel'
    });
    if (!name?.trim()) return;

    const tabId = openHostExtensionTab('dashboard', { mode: 'edit' }, { title: name.trim() });
    useDashboardStore.getState().createDashboard(tabId, seed.connectionId, seed.database);
    useDashboardStore.getState().setDashboardTitle(tabId, name.trim());
    finish(tabId);
  };

  const handleAddToOpenTab = (tabId: string) => {
    finish(tabId);
  };

  const handleAddToSavedDoc = (doc: (typeof savedDashboards)[number]) => {
    const tabId = openHostCloudDocumentTab(doc.id, doc.name, 'dashboard', doc.content, {
      connectionId: doc.connectionId,
      database: doc.database,
      mode: 'edit'
    });
    finish(tabId);
  };

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title="Add to Dashboard" size="sm">
      <Dialog.Body>
        <button
          className="border-border hover:border-accent hover:bg-bg-hover text-text-primary flex items-center gap-2 rounded border border-dashed p-2 text-left text-xs font-medium transition-colors"
          onClick={handleCreateNew}
        >
          <Plus size={14} className="text-accent" />
          New Dashboard...
        </button>

        {(openDashboardTabs.length > 0 || savedDashboards.length > 0) && (
          <div className="flex max-h-[320px] flex-col gap-1 overflow-y-auto">
            {openDashboardTabs.map(tab => (
              <button
                key={tab.id}
                className="hover:bg-bg-hover text-text-primary flex items-center gap-2 rounded p-2 text-left text-xs transition-colors"
                onClick={() => handleAddToOpenTab(tab.id)}
              >
                <LayoutDashboard size={14} className="text-text-muted shrink-0" />
                <span className="truncate">{tab.title}</span>
                <span className="text-text-muted ml-auto shrink-0 text-[10px]">Open</span>
              </button>
            ))}
            {savedDashboards.map(doc => (
              <button
                key={doc.id}
                className="hover:bg-bg-hover text-text-primary flex items-center gap-2 rounded p-2 text-left text-xs transition-colors"
                onClick={() => handleAddToSavedDoc(doc)}
              >
                <LayoutDashboard size={14} className="text-text-muted shrink-0" />
                <span className="truncate">{doc.name}</span>
              </button>
            ))}
          </div>
        )}
      </Dialog.Body>

      <Dialog.Footer>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
      </Dialog.Footer>
    </Dialog>
  );
}
