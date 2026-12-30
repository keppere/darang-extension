import { useState } from 'react';
import type { SshPrompt, SshPromptAnswer } from '@ext/ssh/shared/types';
import { Button, Checkbox, Dialog, Input } from '@host/renderer/ui';
import { showAppWindow } from '@host/renderer/uiState';

interface Props {
  prompt: SshPrompt;
  onAnswer: (answer: SshPromptAnswer) => void;
}

const Fingerprint = ({ label, value }: { label: string; value: string }) => (
  <div className="flex flex-col gap-1">
    <span className="text-text-muted text-xs">{label}</span>
    <code className="bg-bg-surface-high text-text-primary rounded-md px-2 py-1.5 font-mono text-xs break-all select-all">
      {value}
    </code>
  </div>
);

const hostAndPort = ({ host, port }: { host: string; port: number }) =>
  port === 22 ? host : `${host.includes(':') ? `[${host}]` : host}:${port}`;

/**
 * A question an SSH login asks: whether to trust a host key, or a password,
 * passphrase or one-time code. Answered through the session's port; closing the
 * dialog is always a "no".
 */
export function SshPromptDialog({ prompt, onAnswer }: Props) {
  switch (prompt.kind) {
    case 'hostkey-unknown':
      return <UnknownHostKey prompt={prompt} onAnswer={onAnswer} />;
    case 'hostkey-mismatch':
      return <ChangedHostKey prompt={prompt} onAnswer={onAnswer} />;
    case 'password':
      return (
        <SecretPrompt
          title={`Password for ${prompt.user}@${hostAndPort(prompt)}`}
          label="Password"
          error={prompt.retry ? 'The server did not accept that password. Try again.' : undefined}
          onAnswer={value => onAnswer({ kind: 'secret', value })}
        />
      );
    case 'passphrase':
      return (
        <SecretPrompt
          title="Private key passphrase"
          label={`Passphrase for ${prompt.keyLabel}`}
          error={prompt.retry ? 'That passphrase did not unlock the key. Try again.' : undefined}
          onAnswer={value => onAnswer({ kind: 'secret', value })}
        />
      );
    case 'keyboard-interactive':
      return <KeyboardInteractive prompt={prompt} onAnswer={onAnswer} />;
  }
}

function UnknownHostKey({
  prompt,
  onAnswer
}: {
  prompt: Extract<SshPrompt, { kind: 'hostkey-unknown' }>;
  onAnswer: Props['onAnswer'];
}) {
  const reject = () => onAnswer({ kind: 'hostkey', decision: 'reject' });
  const where = hostAndPort(prompt);
  // A host that already has a trusted key showing a different type is what a
  // downgrade or an impersonating server looks like, so it is not treated as
  // an ordinary first contact: trusting it takes an explicit confirmation.
  const newType = prompt.knownTypes.length > 0;
  const [checked, setChecked] = useState(false);
  return (
    <Dialog
      isOpen
      onClose={reject}
      title={newType ? 'Unexpected host key type' : 'Unknown host key'}
      size="md"
      closeOnOverlayClick={false}
    >
      <Dialog.Body>
        {newType ? (
          <>
            <div className="text-warning bg-warning-muted rounded-md p-2 text-sm font-semibold">
              {where} presented a {prompt.key.keyType} key, but this device trusts its{' '}
              {prompt.knownTypes.join(', ')} key.
            </div>
            <p className="text-text-secondary m-0 text-sm">
              Servers normally keep presenting the key type you already trust. This can mean the
              server added a new key — or that someone is intercepting the connection and can’t
              present the trusted one. Check the fingerprint with the server’s administrator.
            </p>
          </>
        ) : (
          <p className="text-text-secondary m-0 text-sm">
            This device has not connected to <strong>{where}</strong> before. Check the fingerprint
            below against the one the server’s administrator gave you before trusting it.
          </p>
        )}
        <Fingerprint label={`${prompt.key.keyType} fingerprint`} value={prompt.key.fingerprint} />
        {newType && (
          <Checkbox
            label="I've confirmed this new fingerprint with the server's administrator"
            checked={checked}
            onChange={e => setChecked(e.target.checked)}
          />
        )}
      </Dialog.Body>
      <Dialog.Footer>
        {/* Focus starts on Cancel, never on a trust button: this dialog can open
            while the user is typing in a terminal, and a stray Enter must not
            trust a key nobody has checked. */}
        <Button autoFocus onClick={reject}>
          Cancel
        </Button>
        <Button
          onClick={() => onAnswer({ kind: 'hostkey', decision: 'accept-once' })}
          disabled={newType && !checked}
        >
          Connect once
        </Button>
        <Button
          variant={newType ? 'warning' : 'primary'}
          onClick={() => onAnswer({ kind: 'hostkey', decision: 'accept-save' })}
          disabled={newType && !checked}
        >
          Trust and connect
        </Button>
      </Dialog.Footer>
    </Dialog>
  );
}

/**
 * Deliberately offers no way to continue: accepting a changed key in one click
 * is exactly the habit an impersonating server relies on. The old key has to be
 * removed under Settings → Known hosts first.
 */
function ChangedHostKey({
  prompt,
  onAnswer
}: {
  prompt: Extract<SshPrompt, { kind: 'hostkey-mismatch' }>;
  onAnswer: Props['onAnswer'];
}) {
  const close = () => onAnswer({ kind: 'hostkey', decision: 'reject' });
  const where = hostAndPort(prompt);
  return (
    <Dialog
      isOpen
      onClose={close}
      title="Host key has changed"
      size="md"
      closeOnOverlayClick={false}
    >
      <Dialog.Body>
        <div className="text-error bg-error-muted rounded-md p-2 text-sm font-semibold">
          The server at {where} is not presenting the key this device trusts. Darang did not
          connect.
        </div>
        <p className="text-text-secondary m-0 text-sm">
          This happens when a server is reinstalled or its keys are rotated — and also when someone
          is intercepting the connection. Confirm with the server’s administrator before doing
          anything else. If the change is expected, remove the old key under{' '}
          <strong>Settings → SSH hosts → Known hosts</strong> and connect again.
        </p>
        <Fingerprint label="Trusted fingerprint" value={prompt.expectedFingerprint} />
        <Fingerprint
          label={`Presented ${prompt.key.keyType} fingerprint`}
          value={prompt.key.fingerprint}
        />
      </Dialog.Body>
      <Dialog.Footer>
        <Button
          onClick={() => {
            close();
            showAppWindow('ssh-known-hosts');
          }}
        >
          Known hosts…
        </Button>
        <Button variant="danger" autoFocus onClick={close}>
          Close
        </Button>
      </Dialog.Footer>
    </Dialog>
  );
}

function SecretPrompt({
  title,
  label,
  error,
  onAnswer
}: {
  title: string;
  label: string;
  error?: string;
  onAnswer: (value: string | null) => void;
}) {
  const [value, setValue] = useState('');
  return (
    <Dialog
      isOpen
      onClose={() => onAnswer(null)}
      title={title}
      size="sm"
      closeOnOverlayClick={false}
    >
      <form
        onSubmit={e => {
          e.preventDefault();
          onAnswer(value);
        }}
      >
        <Dialog.Body>
          <Input
            label={label}
            type="password"
            value={value}
            onChange={e => setValue(e.target.value)}
            error={error}
            autoFocus
          />
        </Dialog.Body>
        <Dialog.Footer>
          <Button type="button" onClick={() => onAnswer(null)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary">
            Log in
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog>
  );
}

function KeyboardInteractive({
  prompt,
  onAnswer
}: {
  prompt: Extract<SshPrompt, { kind: 'keyboard-interactive' }>;
  onAnswer: Props['onAnswer'];
}) {
  const [answers, setAnswers] = useState(() => prompt.prompts.map(() => ''));
  const cancel = () => onAnswer({ kind: 'keyboard-interactive', answers: null });
  return (
    <Dialog
      isOpen
      onClose={cancel}
      // The title is ours, never the server's: a server can call its prompt
      // anything, including something that looks like Darang asking.
      title={`${prompt.user}@${prompt.host} asks`}
      size="sm"
      closeOnOverlayClick={false}
    >
      <form
        onSubmit={e => {
          e.preventDefault();
          onAnswer({ kind: 'keyboard-interactive', answers });
        }}
      >
        <Dialog.Body>
          <p className="text-text-muted m-0 text-xs">
            These answers go to the SSH server at <strong>{prompt.host}</strong>, not to Darang.
          </p>
          {prompt.name && (
            <p className="text-text-primary m-0 text-sm font-medium">
              “{prompt.name.replace(/\s+/g, ' ').trim()}”
            </p>
          )}
          {prompt.instructions && (
            <p className="text-text-secondary m-0 text-sm whitespace-pre-wrap">
              {prompt.instructions}
            </p>
          )}
          {prompt.prompts.map((p, i) => (
            <Input
              key={i}
              label={p.prompt.trim().replace(/:$/, '')}
              type={p.echo ? 'text' : 'password'}
              value={answers[i]}
              onChange={e => setAnswers(a => a.map((v, j) => (j === i ? e.target.value : v)))}
              autoFocus={i === 0}
              autoComplete={p.echo ? 'one-time-code' : 'off'}
            />
          ))}
        </Dialog.Body>
        <Dialog.Footer>
          <Button type="button" onClick={cancel}>
            Cancel
          </Button>
          <Button type="submit" variant="primary">
            Continue
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog>
  );
}
