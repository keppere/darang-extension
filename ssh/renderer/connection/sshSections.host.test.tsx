// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { DialogContext } from '@host/renderer/connectionDialog';
import type { SshDraft } from './sshDraft';
import { forwardsSummary, SshForwardsSection } from './sshSections';

// The kind's modules reach bridges that read preload's API when they load.
vi.hoisted(() => {
  Object.assign(window, { electron: { connection: {}, query: {}, schema: {} } });
});

vi.mock('@renderer/bridge/api', () => ({ api: {}, invoke: vi.fn() }));
vi.mock('../ssh.api', () => ({ sshApi: {} }));

afterEach(cleanup);

const emptyDraft: SshDraft = {
  host: 'server.example.com',
  port: 22,
  user: 'root',
  auth: { method: 'password', savePassword: true }
};

describe('SshForwardsSection component', () => {
  const dummyCtx: DialogContext = {
    isNew: true,
    createItem: vi.fn(),
    askPassword: vi.fn(),
    askInDialog: vi.fn(),
    cache: { get: vi.fn(), set: vi.fn() }
  };

  it('renders all three blocks: local, remote, and SOCKS5 proxy', () => {
    render(
      <SshForwardsSection
        draft={emptyDraft}
        patch={vi.fn()}
        errors={{}}
        identity={{ name: 'server', environment: 'development', color: '' }}
        ctx={dummyCtx}
      />
    );

    expect(screen.getByText('Local forwards (-L)')).toBeDefined();
    expect(screen.getByText('Remote forwards (-R)')).toBeDefined();
    expect(screen.getByText('SOCKS5 proxy (-D)')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Add forward' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Add remote forward' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Add SOCKS5 proxy' })).toBeDefined();
  });

  it('adds, edits and removes a local forward (-L)', () => {
    const patch = vi.fn();
    const { rerender } = render(
      <SshForwardsSection
        draft={emptyDraft}
        patch={patch}
        errors={{}}
        identity={{ name: 'server', environment: 'development', color: '' }}
        ctx={dummyCtx}
      />
    );

    // Click "Add forward"
    fireEvent.click(screen.getByRole('button', { name: 'Add forward' }));
    expect(patch).toHaveBeenCalledWith(
      expect.objectContaining({
        forwards: expect.arrayContaining([
          expect.objectContaining({ localPort: 0, remoteHost: '', remotePort: 0 })
        ])
      })
    );

    // Rerender with the forward populated
    const draftWithLocal: SshDraft = {
      ...emptyDraft,
      forwards: [{ id: 'fwd-1', localPort: 5433, remoteHost: 'db.internal', remotePort: 5432 }]
    };

    rerender(
      <SshForwardsSection
        draft={draftWithLocal}
        patch={patch}
        errors={{}}
        identity={{ name: 'server', environment: 'development', color: '' }}
        ctx={dummyCtx}
      />
    );

    expect((screen.getByLabelText('Local port') as HTMLInputElement).value).toBe('5433');
    expect((screen.getByLabelText('Remote host') as HTMLInputElement).value).toBe('db.internal');
    expect((screen.getByLabelText('Remote port') as HTMLInputElement).value).toBe('5432');

    // Remove the forward
    fireEvent.click(screen.getByRole('button', { name: 'Remove this forward' }));
    expect(patch).toHaveBeenCalledWith({ forwards: undefined });
  });

  it('adds, edits, and removes a remote forward (-R)', () => {
    const patch = vi.fn();
    const { rerender } = render(
      <SshForwardsSection
        draft={emptyDraft}
        patch={patch}
        errors={{}}
        identity={{ name: 'server', environment: 'development', color: '' }}
        ctx={dummyCtx}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add remote forward' }));
    expect(patch).toHaveBeenCalledWith(
      expect.objectContaining({
        remoteForwards: expect.arrayContaining([
          expect.objectContaining({
            remotePort: 0,
            remoteBindAddress: '127.0.0.1',
            targetHost: '127.0.0.1',
            targetPort: 0
          })
        ])
      })
    );

    const draftWithRemote: SshDraft = {
      ...emptyDraft,
      remoteForwards: [
        {
          id: 'rf-1',
          remotePort: 0,
          remoteBindAddress: '127.0.0.1',
          targetHost: '127.0.0.1',
          targetPort: 3000
        }
      ]
    };

    rerender(
      <SshForwardsSection
        draft={draftWithRemote}
        patch={patch}
        errors={{}}
        identity={{ name: 'server', environment: 'development', color: '' }}
        ctx={dummyCtx}
      />
    );

    // Shows hint for port 0
    expect(screen.getByText('Port 0: server picks a free port.')).toBeDefined();

    // Loopback target should NOT show exposure warning or confirmation checkbox
    expect(screen.queryByText(/Warning: Exposing target/)).toBeNull();
    expect(
      screen.queryByRole('checkbox', {
        name: /I understand that any user on the remote server can reach this address/i
      })
    ).toBeNull();

    // Remove the remote forward
    fireEvent.click(screen.getByRole('button', { name: 'Remove this remote forward' }));
    expect(patch).toHaveBeenCalledWith({ remoteForwards: undefined });
  });

  it('shows GatewayPorts warning when remote forward bind address is 0.0.0.0', () => {
    const draft: SshDraft = {
      ...emptyDraft,
      remoteForwards: [
        {
          id: 'rf-1',
          remotePort: 8080,
          remoteBindAddress: '0.0.0.0',
          targetHost: '127.0.0.1',
          targetPort: 8080
        }
      ]
    };

    render(
      <SshForwardsSection
        draft={draft}
        patch={vi.fn()}
        errors={{}}
        identity={{ name: 'server', environment: 'development', color: '' }}
        ctx={dummyCtx}
      />
    );

    expect(
      screen.getByText(/Exposure on 0.0.0.0 also depends on the server's GatewayPorts setting/)
    ).toBeDefined();
  });

  it('shows warning and confirmation checkbox when remote targetHost is non-loopback', () => {
    const patch = vi.fn();
    const draft: SshDraft = {
      ...emptyDraft,
      remoteForwards: [
        {
          id: 'rf-1',
          remotePort: 8080,
          remoteBindAddress: '127.0.0.1',
          targetHost: '192.168.1.100',
          targetPort: 3000
        }
      ]
    };

    const { rerender } = render(
      <SshForwardsSection
        draft={draft}
        patch={patch}
        errors={{}}
        identity={{ name: 'server', environment: 'development', color: '' }}
        ctx={dummyCtx}
      />
    );

    expect(
      screen.getByText(
        /Warning: Exposing target 192.168.1.100:3000 allows any user or process on the remote SSH server/
      )
    ).toBeDefined();

    const checkbox = screen.getByRole('checkbox', {
      name: 'I understand that any user on the remote server can reach this address through my computer'
    });
    expect(checkbox).toBeDefined();
    expect(checkbox.getAttribute('aria-checked') === 'true').toBe(false);

    fireEvent.click(checkbox);
    expect(patch).toHaveBeenCalledWith(
      expect.objectContaining({
        remoteForwards: [expect.objectContaining({ allowNonLoopbackTarget: true })]
      })
    );

    // When checked, checkbox is checked
    rerender(
      <SshForwardsSection
        draft={{
          ...draft,
          remoteForwards: [{ ...draft.remoteForwards![0], allowNonLoopbackTarget: true }]
        }}
        patch={patch}
        errors={{}}
        identity={{ name: 'server', environment: 'development', color: '' }}
        ctx={dummyCtx}
      />
    );
    const checkedBox = screen.getByRole('checkbox', {
      name: 'I understand that any user on the remote server can reach this address through my computer'
    });
    expect(checkedBox.getAttribute('aria-checked') === 'true').toBe(true);
  });

  it('drops the non-loopback confirmation when the target host changes', () => {
    const patch = vi.fn();
    const draft: SshDraft = {
      ...emptyDraft,
      remoteForwards: [
        {
          id: 'rf-1',
          remotePort: 8080,
          remoteBindAddress: '127.0.0.1',
          targetHost: '192.168.1.100',
          targetPort: 3000,
          allowNonLoopbackTarget: true
        }
      ]
    };
    render(
      <SshForwardsSection
        draft={draft}
        patch={patch}
        errors={{}}
        identity={{ name: 'server', environment: 'development', color: '' }}
        ctx={dummyCtx}
      />
    );

    fireEvent.change(screen.getByLabelText('Target host'), { target: { value: '10.0.0.9' } });
    expect(patch).toHaveBeenCalledWith({
      remoteForwards: [
        expect.objectContaining({ targetHost: '10.0.0.9', allowNonLoopbackTarget: undefined })
      ]
    });
  });

  it('adds, edits, and removes a SOCKS5 dynamic forward (-D)', () => {
    const patch = vi.fn();
    const { rerender } = render(
      <SshForwardsSection
        draft={emptyDraft}
        patch={patch}
        errors={{}}
        identity={{ name: 'server', environment: 'development', color: '' }}
        ctx={dummyCtx}
      />
    );

    expect(
      screen.getByText('Any program on this computer can use it while connected.')
    ).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Add SOCKS5 proxy' }));
    expect(patch).toHaveBeenCalledWith(
      expect.objectContaining({
        dynamicForwards: expect.arrayContaining([expect.objectContaining({ localPort: 0 })])
      })
    );

    const draftWithDynamic: SshDraft = {
      ...emptyDraft,
      dynamicForwards: [{ id: 'df-1', localPort: 1080 }]
    };

    rerender(
      <SshForwardsSection
        draft={draftWithDynamic}
        patch={patch}
        errors={{}}
        identity={{ name: 'server', environment: 'development', color: '' }}
        ctx={dummyCtx}
      />
    );

    expect((screen.getByLabelText('Local port') as HTMLInputElement).value).toBe('1080');

    fireEvent.click(screen.getByRole('button', { name: 'Remove this SOCKS5 proxy' }));
    expect(patch).toHaveBeenCalledWith({ dynamicForwards: undefined });
  });

  it('displays validation errors passed to the section', () => {
    render(
      <SshForwardsSection
        draft={emptyDraft}
        patch={vi.fn()}
        errors={{
          fwd1: 'Remote forward #1 target host is required.',
          fwd2: 'Port 5433 is used by more than one local or dynamic forward.'
        }}
        identity={{ name: 'server', environment: 'development', color: '' }}
        ctx={dummyCtx}
      />
    );

    expect(screen.getByText('Remote forward #1 target host is required.')).toBeDefined();
    expect(
      screen.getByText('Port 5433 is used by more than one local or dynamic forward.')
    ).toBeDefined();
  });
});

describe('forwardsSummary', () => {
  it('returns undefined when there are no forwards of any kind', () => {
    expect(forwardsSummary(emptyDraft)).toBeUndefined();
    expect(
      forwardsSummary({ ...emptyDraft, forwards: [], remoteForwards: [], dynamicForwards: [] })
    ).toBeUndefined();
  });

  it('returns total count across local, remote and dynamic forwards', () => {
    const draft: SshDraft = {
      host: 'box',
      port: 22,
      user: 'ada',
      auth: { method: 'password' },
      forwards: [{ id: '1', localPort: 5432, remoteHost: 'db', remotePort: 5432 }],
      remoteForwards: [
        {
          id: '2',
          remotePort: 0,
          remoteBindAddress: '127.0.0.1',
          targetHost: '127.0.0.1',
          targetPort: 3000
        },
        {
          id: '3',
          remotePort: 8080,
          remoteBindAddress: '127.0.0.1',
          targetHost: '127.0.0.1',
          targetPort: 80
        }
      ],
      dynamicForwards: [{ id: '4', localPort: 1080 }]
    };

    expect(forwardsSummary(draft)).toBe('4');
  });
});
