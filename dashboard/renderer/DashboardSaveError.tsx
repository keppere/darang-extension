import { Button } from '@host/renderer/ui';
import { log as rootLog } from '@host/renderer/log';
import { flushDashboardAutosave } from '@ext/dashboard/renderer/dashboardAutosave';
import { useDashboardStore } from '@ext/dashboard/renderer/dashboard.store';

const log = rootLog.child('dashboard-save-error');

interface DashboardSaveErrorProps {
  tabId: string;
}

/** Says that the last save failed and why, with a retry. Nothing while saving works. */
export function DashboardSaveError({ tabId }: DashboardSaveErrorProps) {
  const saveError = useDashboardStore(s => s.saveErrors[tabId]);
  if (!saveError) return null;

  const retry = () => {
    flushDashboardAutosave(tabId).catch(err => {
      log.error('Retrying a dashboard save failed', err, { tabId });
    });
  };

  return (
    <div
      role="status"
      data-testid="dashboard-save-error"
      className="border-border bg-bg-surface flex items-center justify-between gap-2 border-b px-4 py-1.5 text-xs"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="text-error shrink-0 font-medium">Not saved</span>
        <span className="text-text-secondary truncate" title={saveError}>
          {saveError}
        </span>
      </div>
      <Button variant="secondary" size="sm" data-testid="dashboard-save-retry" onClick={retry}>
        Retry
      </Button>
    </div>
  );
}
