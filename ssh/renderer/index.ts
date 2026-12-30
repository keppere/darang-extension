import { createElement, lazy, type ComponentType } from 'react';
import { Activity, ArrowDownUp, SquareTerminal } from 'lucide-react';
import { defineRendererExtension } from '@host/renderer/define';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { manifest } from '../manifest';
import { useSshStore } from './ssh.store';
import { guardSshClose } from './sshCloseGuard';
import { sshSectionKey, type SftpTabState, type SshTab, type SshTabKind } from './sshTabs';
import { SshStatusBar } from './components/SshStatusBar';
import { log as rootLog } from '@host/renderer/log';
import type { KindRendererPack } from '@host/renderer/kindPacks';
import { sshKindCore } from '../shared/kindCore';
import { sshConnectionInput } from './connection/sshConnectionInput';
import { sshConnectionKind } from './connection/sshConnectionKind';
import { sshTunnelSource } from './connection/sshTunnelSource';
import { sshKindItems } from './sshKindItems';
import { sshHomeResource } from './home/sshHomeResource';
import { sshSidebarSection } from './sidebar/sshSidebarSection';
import { sshNavigatorRoot } from './sshNavigatorRoot';
import { sshSettingsPage } from './sshSettingsPage';
import { importSshConfigWindow, knownHostsWindow } from './sshWindows';

const log = rootLog.child('ssh-tabs');

interface SshTabViewProps {
  tab: SshTab;
  isActive: boolean;
}

/** An SSH tab's view, given the tab under the names it was written with. */
function sshTabView<K extends SshTabKind>(
  load: () => Promise<{ default: ComponentType<SshTabViewProps> }>,
  toTab: (props: TabViewProps<K>) => SshTab
) {
  return lazy(() =>
    load().then(m => {
      const View = m.default;
      function SshTabView(props: TabViewProps<K>) {
        return createElement(View, { tab: toTab(props), isActive: props.isActive });
      }
      return { default: SshTabView };
    })
  );
}

const base = (props: TabViewProps<SshTabKind>, fallbackTitle: string): SshTab => ({
  id: props.tabId,
  title: props.title ?? fallbackTitle,
  sshHostId: props.payload.hostId
});

const TerminalView = sshTabView<'ssh-terminal'>(
  () => import('./components/SshTerminalTab'),
  props => ({ ...base(props, 'Terminal'), sshCwd: props.payload.cwd })
);
const MonitorView = sshTabView<'ssh-monitor'>(
  () => import('./components/SshMonitorTab'),
  props => base(props, 'Monitor')
);
const SftpView = sshTabView<'ssh-sftp'>(
  () => import('./components/sftp/SftpTab'),
  props => ({ ...base(props, 'SFTP'), sftpState: props.payload.sftp })
);

function icon(Icon: typeof SquareTerminal, color: string) {
  return function SshTabIcon() {
    return createElement(Icon, { className: color, size: 14 });
  };
}

/** A tab saved by a version before SSH tabs were an extension's: its flag, host, live session and own fields. */
function legacy(raw: Readonly<Record<string, unknown>>, flag: string) {
  if (raw[flag] !== true || typeof raw.sshHostId !== 'string') return undefined;
  return {
    hostId: raw.sshHostId,
    sessionId: typeof raw.sshSessionId === 'string' ? raw.sshSessionId : undefined
  };
}

const isSftpState = (value: unknown): value is SftpTabState =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Closing a tab ends its session; the host connection lingers briefly for reuse. */
function endSession({ sessionId }: { sessionId?: string }, tabId: string): void {
  if (!sessionId) return;
  useSshStore
    .getState()
    .closeSession(sessionId)
    .catch(err => {
      log.warn('Failed to close SSH session of tab', err, { tabId });
    });
}

// Every SSH tab kind is listed under its host, saved with its live session so a reload reattaches, kept mounted
// (a remount would replay a whole screen, redraw a chart from history or drop a folder the user navigated to), and
// never shows a database's console or status.
const shared = {
  persisted: true,
  pinned: true,
  hidesDatabaseConsole: true,
  sectionKey: (payload: { hostId: string }) => sshSectionKey(payload.hostId),
  onClosed: endSession,
  statusBar: SshStatusBar
} as const;

/** SSH hosts in the renderer: every surface the kind adds. */
export const sshRendererPack: KindRendererPack = {
  core: sshKindCore,
  input: sshConnectionInput,
  connectionKind: sshConnectionKind,
  items: sshKindItems,
  homeResource: sshHomeResource,
  sidebarSection: sshSidebarSection,
  navigatorRoot: sshNavigatorRoot,
  tunnelSource: sshTunnelSource,
  settingsPages: [sshSettingsPage],
  appWindows: { 'ssh-known-hosts': knownHostsWindow, 'ssh-import-config': importSshConfigWindow }
};

export const sshRenderer = defineRendererExtension({
  kind: 'connection-kind',
  manifest,
  pack: sshRendererPack,
  activate(ctx) {
    ctx.aiActions.register('open_ssh', {
      describe: action => `Open SSH ${action.kind ?? 'terminal'}`,
      // It reaches host stores, which do not load in plain Node.
      run: async action => (await import('./sshAiActions')).runOpenSsh(action)
    });
    ctx.tabKinds.register({
      id: 'ssh-terminal',
      title: 'Terminal',
      component: TerminalView,
      icon: icon(SquareTerminal, 'text-success'),
      ...shared,
      migrateV1(raw) {
        const tab = legacy(raw, 'isSshTerminalTab');
        return tab && { ...tab, cwd: typeof raw.sshCwd === 'string' ? raw.sshCwd : undefined };
      }
    });
    ctx.tabKinds.register({
      id: 'ssh-monitor',
      title: 'Monitor',
      component: MonitorView,
      icon: icon(Activity, 'text-accent'),
      ...shared,
      migrateV1: raw => legacy(raw, 'isSshMonitorTab')
    });
    ctx.tabKinds.register({
      id: 'ssh-sftp',
      title: 'SFTP',
      component: SftpView,
      icon: icon(ArrowDownUp, 'text-warning'),
      ...shared,
      migrateV1(raw) {
        const tab = legacy(raw, 'isSshSftpTab');
        return tab && { ...tab, sftp: isSftpState(raw.sftpState) ? raw.sftpState : {} };
      }
    });
    ctx.tabs.guardClose(guardSshClose);
  }
});
