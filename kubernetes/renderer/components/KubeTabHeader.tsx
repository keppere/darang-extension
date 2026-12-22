import type { ReactNode } from 'react';

export interface KubeTabHeaderProps {
  /** Leading icon (KubeKindIcon, Lucide icon) */
  icon?: ReactNode;
  /** Primary title (resource name, instance) */
  title: string;
  /** Whether the title should render in monospace (default false) */
  monoTitle?: boolean;
  /** Bordered badge text, e.g. 'Pod', 'Deployment', 'Application' */
  kindBadge?: string;
  /** Secondary breadcrumb info, e.g. 'namespace · cluster' */
  secondaryInfo?: string;
  /** Alert node (e.g. the Deleted badge) */
  alert?: ReactNode;
  /** Whether the cluster is read-only */
  readOnly?: boolean;
  /** Action buttons / icons on far right */
  actions?: ReactNode;
  /** Middle/toolbar slot */
  children?: ReactNode;
  /** Optional class override or extension */
  className?: string;
}

/**
 * Standard header bar for Kubernetes detail tabs (object tabs, application tabs).
 * Layout: left `icon · title · kindBadge · secondaryInfo · alert`, right `readOnly pill · actions`.
 * Secondary info truncates first, then the title; icon, badge, alert, read-only pill and actions never shrink.
 */
export function KubeTabHeader({
  icon,
  title,
  monoTitle = false,
  kindBadge,
  secondaryInfo,
  alert,
  readOnly = false,
  actions,
  children,
  className = ''
}: KubeTabHeaderProps) {
  return (
    <div
      data-testid="kube-tab-header"
      className={`border-border flex h-(--header-height) shrink-0 items-center gap-2 border-b px-4 ${className}`.trim()}
    >
      {icon && <span className="text-text-muted flex shrink-0 items-center">{icon}</span>}
      <span
        className={`text-text-primary min-w-0 truncate text-sm font-semibold ${monoTitle ? 'font-mono' : ''}`}
      >
        {title}
      </span>
      {kindBadge && (
        <span className="border-border text-text-muted shrink-0 rounded border px-1.5 py-0.5 text-[10px]">
          {kindBadge}
        </span>
      )}
      {secondaryInfo && (
        <span className="text-text-muted min-w-0 shrink-[2] truncate text-xs" title={secondaryInfo}>
          {secondaryInfo}
        </span>
      )}
      {alert && <span className="flex shrink-0 items-center">{alert}</span>}
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {children}
        {readOnly && (
          <span className="border-border text-text-muted shrink-0 rounded border px-1.5 text-[10px] leading-4">
            Read-only
          </span>
        )}
        {actions}
      </div>
    </div>
  );
}
