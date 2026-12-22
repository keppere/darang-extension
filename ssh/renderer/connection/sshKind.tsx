// ──────────────────────────────────────────────
// The SSH host kind of the connection dialog. Saved through ssh.store, never
// as a ConnectionConfig.
// ──────────────────────────────────────────────

import {
  ArrowRightLeft,
  KeyRound,
  Link,
  Plug,
  Route,
  SquareTerminal,
  Terminal
} from 'lucide-react';
import { SSH_HOST_DEFAULTS, type SshHostConfig, type SshPromptAnswer } from '@ext/ssh/shared/types';
import { useSshStore } from '../ssh.store';
import { SshPromptDialog } from '../components/SshPromptDialog';
import { openSshTab } from '../openSshTab';
import { testSshHost } from '../testSshHost';
import { isLoopbackHost } from '@shared/utils/localConnection';
import {
  authSummary,
  forwardsSummary,
  jumpSummary,
  SshAuthSection,
  SshConnectionSection,
  SshForwardsSection,
  SshJumpSection,
  SshTerminalSection,
  SshUsedBySection,
  usedBySummary
} from './sshSections';
import {
  validPort,
  type ConnectionKind,
  type DialogContext,
  type Identity,
  type SectionErrors
} from '@host/renderer/connectionDialog';
import type { SshDraft } from './sshDraft';

export function emptySshDraft(): SshDraft {
  return {
    host: '',
    port: SSH_HOST_DEFAULTS.port,
    user: '',
    auth: { method: 'password', savePassword: true },
    keepaliveIntervalSec: SSH_HOST_DEFAULTS.keepaliveIntervalSec,
    terminal: { term: SSH_HOST_DEFAULTS.term, scrollback: SSH_HOST_DEFAULTS.scrollback }
  };
}

/** A value, or undefined when it's the default — a host stores only what it chose. */
const unlessDefault = <T,>(value: T | undefined, fallback: T): T | undefined =>
  value === fallback ? undefined : value;

export function sshFromHost(host: SshHostConfig): { draft: SshDraft; identity: Identity } {
  return {
    draft: {
      host: host.host,
      port: host.port,
      user: host.user,
      auth: host.auth,
      // Unset settings show the value they fall back to, not an empty field.
      keepaliveIntervalSec: host.keepaliveIntervalSec ?? SSH_HOST_DEFAULTS.keepaliveIntervalSec,
      startupCommand: host.startupCommand,
      jumpHostId: host.jumpHostId,
      forwards: host.forwards,
      remoteForwards: host.remoteForwards,
      dynamicForwards: host.dynamicForwards,
      terminal: {
        ...host.terminal,
        term: host.terminal?.term || SSH_HOST_DEFAULTS.term,
        scrollback: host.terminal?.scrollback ?? SSH_HOST_DEFAULTS.scrollback
      },
      legacyAlgorithms: host.legacyAlgorithms
    },
    identity: {
      name: host.name,
      environment: host.environment ?? 'development',
      color: host.color ?? ''
    }
  };
}

export function toHost(
  draft: SshDraft,
  identity: Identity,
  id: string,
  initialProjects?: Array<{ id: string; name: string }>
): SshHostConfig {
  const existing = useSshStore.getState().hosts.find(h => h.id === id);
  // Values equal to the default are dropped, so a host that never chose one
  // follows the default if it changes; a cleared field means the default too.
  const term = unlessDefault(draft.terminal?.term?.trim() || undefined, SSH_HOST_DEFAULTS.term);
  const scrollback = unlessDefault(draft.terminal?.scrollback, SSH_HOST_DEFAULTS.scrollback);
  const terminal = term || scrollback !== undefined ? { term, scrollback } : undefined;
  return {
    ...existing,
    ...draft,
    id,
    name: identity.name.trim(),
    kind: 'ssh',
    host: draft.host.trim(),
    user: draft.user.trim(),
    keepaliveIntervalSec: unlessDefault(
      draft.keepaliveIntervalSec,
      SSH_HOST_DEFAULTS.keepaliveIntervalSec
    ),
    legacyAlgorithms: draft.legacyAlgorithms || undefined,
    terminal,
    forwards: draft.forwards?.length ? draft.forwards : undefined,
    remoteForwards: draft.remoteForwards?.length ? draft.remoteForwards : undefined,
    dynamicForwards: draft.dynamicForwards?.length ? draft.dynamicForwards : undefined,
    color: identity.color || undefined,
    environment: identity.environment,
    projects: existing?.projects ?? initialProjects
  };
}

export function validate(draft: SshDraft): SectionErrors {
  const errors: SectionErrors = {};
  const add = (section: string, field: string, message: string) => {
    errors[section] = { ...errors[section], [field]: message };
  };
  if (!draft.host.trim()) add('connection', 'host', 'Enter the host.');
  if (!validPort(draft.port)) add('connection', 'port', 'A port is a number from 1 to 65535.');
  if (!draft.user.trim()) add('connection', 'user', 'Enter the user to log in as.');
  const keepalive = draft.keepaliveIntervalSec;
  if (keepalive !== undefined && (!Number.isFinite(keepalive) || keepalive < 0)) {
    add('connection', 'keepaliveIntervalSec', 'Enter a number of seconds, or 0.');
  }
  if (draft.auth.method === 'privateKey') {
    if (draft.auth.privateKey !== undefined) {
      if (!draft.auth.privateKey.trim())
        add('auth', 'privateKey', 'Paste the private key, or import it.');
    } else if (!draft.auth.privateKeyPath?.trim()) {
      add('auth', 'privateKeyPath', 'Choose the key file.');
    }
  }

  // ── Port forwards validation ──
  const seenLocalPorts = new Map<number, string>();

  // Local forwards (-L)
  const incompleteLocal = (draft.forwards ?? []).some(
    f => !validPort(f.localPort) || !validPort(f.remotePort) || !f.remoteHost.trim()
  );
  if (incompleteLocal) {
    add('forwards', 'forwards', 'Complete or remove the unfinished port forward.');
  }

  (draft.forwards ?? []).forEach((f, idx) => {
    const rowName = `Local forward #${idx + 1}`;
    if (!validPort(f.localPort)) {
      add(
        'forwards',
        `local_${idx}_localPort`,
        `${rowName} local port must be a number between 1 and 65535.`
      );
    } else if (seenLocalPorts.has(f.localPort)) {
      add(
        'forwards',
        `local_${idx}_duplicate`,
        `${rowName}: Port ${f.localPort} is used by more than one local or dynamic forward.`
      );
    } else {
      seenLocalPorts.set(f.localPort, rowName);
    }
    if (!f.remoteHost.trim()) {
      add('forwards', `local_${idx}_remoteHost`, `${rowName} remote host is required.`);
    }
    if (!validPort(f.remotePort)) {
      add(
        'forwards',
        `local_${idx}_remotePort`,
        `${rowName} remote port must be a number between 1 and 65535.`
      );
    }
  });

  // Dynamic forwards (-D)
  (draft.dynamicForwards ?? []).forEach((df, idx) => {
    const rowName = `Dynamic forward #${idx + 1}`;
    if (!validPort(df.localPort)) {
      add(
        'forwards',
        `dynamic_${idx}_localPort`,
        `${rowName} local port must be a number between 1 and 65535.`
      );
    } else if (seenLocalPorts.has(df.localPort)) {
      add(
        'forwards',
        `dynamic_${idx}_duplicate`,
        `${rowName}: Port ${df.localPort} is used by more than one local or dynamic forward.`
      );
    } else {
      seenLocalPorts.set(df.localPort, rowName);
    }
  });

  // Remote forwards (-R)
  const seenRemoteBinds = new Set<string>();
  (draft.remoteForwards ?? []).forEach((rf, idx) => {
    const rowName = `Remote forward #${idx + 1}`;
    const remotePortValid =
      Number.isInteger(rf.remotePort) && rf.remotePort >= 0 && rf.remotePort <= 65535;
    if (!remotePortValid) {
      add(
        'forwards',
        `remote_${idx}_remotePort`,
        `${rowName} remote port must be a number between 0 and 65535.`
      );
    } else if (rf.remotePort !== 0) {
      const bindAddr = rf.remoteBindAddress?.trim() || '127.0.0.1';
      const key = `${bindAddr}:${rf.remotePort}`;
      if (seenRemoteBinds.has(key)) {
        add(
          'forwards',
          `remote_${idx}_duplicate`,
          `${rowName} binds port ${rf.remotePort} on ${bindAddr}, which another remote forward already uses.`
        );
      } else {
        seenRemoteBinds.add(key);
      }
    }

    let targetHost = String(rf.targetHost ?? '').trim();
    if (!targetHost) {
      add('forwards', `remote_${idx}_targetHost`, `${rowName} target host is required.`);
    } else {
      const bracketed = targetHost.match(/^\[(.+)\]$/);
      if (bracketed) {
        targetHost = bracketed[1].trim();
      }
      if (!isLoopbackHost(targetHost) && !rf.allowNonLoopbackTarget) {
        add(
          'forwards',
          `remote_${idx}_allowNonLoopbackTarget`,
          `${rowName} targets ${targetHost}, which is not on this computer. Confirm it explicitly: the remote machine will be able to reach that address.`
        );
      }
    }

    if (!validPort(rf.targetPort)) {
      add(
        'forwards',
        `remote_${idx}_targetPort`,
        `${rowName} target port must be a number between 1 and 65535.`
      );
    }
  });

  return errors;
}

const STEP_SECTION: Record<string, string> = {
  reach: 'connection',
  hostkey: 'connection',
  login: 'auth'
};

export const SSH_KIND: ConnectionKind<SshDraft> & { id: 'ssh' } = {
  id: 'ssh',
  family: 'remote',
  label: 'SSH host',
  blurb: 'Terminal, tunnels, forwards',
  icon: size => <SquareTerminal size={size} />,
  primaryLabel: 'Save and open terminal',
  productionHint:
    'Production: pasting several lines, or a line ending in a line break, into its terminal asks you first.',
  empty: emptySshDraft,
  emptyIdentity: () => ({ name: '', environment: 'development', color: '' }),
  sections: [
    { id: 'connection', label: 'Connection', icon: Plug, Component: SshConnectionSection },
    {
      id: 'auth',
      label: 'Authentication',
      icon: KeyRound,
      Component: SshAuthSection,
      summary: authSummary
    },
    {
      id: 'jump',
      label: 'Jump host',
      icon: Route,
      Component: SshJumpSection,
      summary: jumpSummary
    },
    {
      id: 'forwards',
      label: 'Port forwards',
      icon: ArrowRightLeft,
      Component: SshForwardsSection,
      summary: forwardsSummary
    },
    { id: 'terminal', label: 'Terminal', icon: Terminal, Component: SshTerminalSection },
    {
      id: 'usedby',
      label: 'Used by',
      icon: Link,
      Component: SshUsedBySection,
      summary: usedBySummary
    }
  ],
  validate,
  sectionForStep: step => STEP_SECTION[step] ?? 'connection',
  test: (draft, identity, ctx: DialogContext) =>
    testSshHost(toHost(draft, identity, ctx.configId ?? 'temp', ctx.initialProjects), prompt =>
      ctx.askInDialog<SshPromptAnswer>(answer => (
        <SshPromptDialog prompt={prompt} onAnswer={answer} />
      ))
    ),
  save: async (draft, identity, ctx) => {
    const store = useSshStore.getState();
    if (ctx.configId) {
      await store.update(toHost(draft, identity, ctx.configId, ctx.initialProjects));
      return ctx.configId;
    }
    const saved = await store.add(
      toHost(draft, identity, crypto.randomUUID(), ctx.initialProjects)
    );
    return saved.id;
  },
  suggestName: draft =>
    draft.host ? `${draft.user ? `${draft.user}@` : ''}${draft.host}` : 'New SSH host',
  afterSave: id => {
    openSshTab(id);
  }
};
