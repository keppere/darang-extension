// ──────────────────────────────────────────────
// Connection form fields for MongoDB: which servers, how to sign in, the client key's passphrase, connection options
// and the read-only switch.
// ──────────────────────────────────────────────

import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Button, Input, SegmentedControl, Select, Toggle } from '@host/renderer/ui';
import { Note, Row, type DbDraft, type SectionProps } from '@host/renderer/connectionDialog';
import { errorMessage } from '@shared/utils/errors';
import {
  asksBeforeDangerous,
  isMongoReadOnly,
  mongoAuthMechanism,
  mongoServers,
  parseMongoNodeList,
  readMongoOptions,
  UNSUPPORTED_MONGO_AUTH,
  type MongoAuthMechanism,
  type MongoOptions,
  type MongoServers
} from '@ext/dialect-mongodb/shared';

type Props = SectionProps<DbDraft>;

const SERVERS: { value: MongoServers; label: string }[] = [
  { value: 'one', label: 'One server' },
  { value: 'several', label: 'Several servers' },
  { value: 'srv', label: 'DNS name (SRV)' }
];

const SERVERS_HINT: Record<MongoServers, string> = {
  one: 'A standalone server, one member of a replica set, or one router of a sharded cluster.',
  several:
    'Members of one replica set, or routers of one sharded cluster. Any that answers is enough.',
  srv: 'Host is a name that lists the servers, as in mongodb+srv:// (Atlas). It has no port.'
};

const AUTH_LABELS: Record<MongoAuthMechanism, string> = {
  default: 'Password',
  'SCRAM-SHA-256': 'Password (SCRAM-SHA-256)',
  'SCRAM-SHA-1': 'Password (SCRAM-SHA-1)',
  'MONGODB-X509': 'X.509 certificate',
  PLAIN: 'LDAP (PLAIN)'
};
const AUTH_OPTIONS = Object.entries(AUTH_LABELS).map(([value, label]) => ({ value, label }));

/** A patch of `mongoOptions` that keeps the settings it does not name. */
function useMongoOptions({ draft, patch }: Pick<Props, 'draft' | 'patch'>) {
  const options = draft.mongoOptions ?? {};
  const set = (next: Partial<MongoOptions>) => patch({ mongoOptions: { ...options, ...next } });
  return { options, set };
}

function seedsProblem(seeds: string | undefined): string | undefined {
  try {
    parseMongoNodeList(seeds);
    return undefined;
  } catch (err) {
    return errorMessage(err);
  }
}

/** Drawn after Host and Port: one server, several or a DNS name, then the sign-in method. */
export function MongoServerFields({ draft, patch }: Props) {
  const { options, set } = useMongoOptions({ draft, patch });
  const servers = mongoServers(draft);
  const mechanism = mongoAuthMechanism(draft);
  const unsupported = Object.hasOwn(UNSUPPORTED_MONGO_AUTH, mechanism)
    ? UNSUPPORTED_MONGO_AUTH[mechanism]
    : undefined;
  const isTlsOff = (draft.sslConfig?.mode ?? 'disable') === 'disable';
  const ignored = options.ignoredUriOptions ?? [];

  return (
    <>
      <SegmentedControl
        label="Servers"
        value={servers}
        onChange={next => set({ servers: next === 'one' ? undefined : next })}
        options={SERVERS}
        hint={SERVERS_HINT[servers]}
      />
      {servers === 'several' && (
        <Input
          label="More servers"
          value={options.seeds ?? ''}
          onChange={e => set({ seeds: e.target.value })}
          placeholder="node-2:27017, node-3:27017"
          error={seedsProblem(options.seeds)}
        />
      )}
      {ignored.length > 0 && (
        <Note tone="warning">Left out of the pasted URI: {ignored.join(', ')}.</Note>
      )}
      <Row>
        <div className="flex-1">
          <Select
            label="Sign-in method"
            value={mechanism}
            onChange={e =>
              set({ authMechanism: e.target.value === 'default' ? undefined : e.target.value })
            }
            options={
              unsupported
                ? [...AUTH_OPTIONS, { value: mechanism, label: unsupported, disabled: true }]
                : AUTH_OPTIONS
            }
            error={
              unsupported
                ? `${unsupported} sign-in is not supported. Choose another method.`
                : undefined
            }
          />
        </div>
        {mechanism !== 'MONGODB-X509' && (
          <div className="flex-1">
            <Input
              label="Authentication database"
              value={options.authSource ?? ''}
              onChange={e => set({ authSource: e.target.value })}
              placeholder={mechanism === 'PLAIN' ? '$external' : 'admin'}
              hint="Where the user is defined."
            />
          </div>
        )}
      </Row>
      {mechanism === 'MONGODB-X509' && (isTlsOff || !draft.sslConfig?.clientCertPath) && (
        <Note tone="warning">
          The client certificate is the sign-in. Turn TLS on and choose it under Security.
        </Note>
      )}
      {mechanism === 'PLAIN' && isTlsOff && (
        <Note tone="warning">
          LDAP sends the password as plain text, so it needs TLS. Turn it on under Security.
        </Note>
      )}
    </>
  );
}

/** Security section: the passphrase of an encrypted client key. */
export function MongoSecurityFields({ draft, patch }: Props) {
  const [isShown, setIsShown] = useState(false);
  const { options, set } = useMongoOptions({ draft, patch });
  if (!draft.sslConfig?.clientCertPath || draft.sslConfig.mode === 'disable') return null;
  return (
    <Input
      label="Client key passphrase"
      type={isShown ? 'text' : 'password'}
      value={options.tlsKeyPassphrase ?? ''}
      onChange={e => set({ tlsKeyPassphrase: e.target.value })}
      placeholder="Only for an encrypted key"
      hint="Leave Client key empty when the certificate file holds the key too."
      rightIcon={
        <Button
          type="button"
          variant="icon"
          size="sm"
          className="p-0.5"
          title={isShown ? 'Hide passphrase' : 'Show passphrase'}
          onClick={() => setIsShown(shown => !shown)}
        >
          {isShown ? <EyeOff size={14} /> : <Eye size={14} />}
        </Button>
      }
    />
  );
}

/** Advanced section: the read-only switch and the connection options. */
export function MongoAdvancedFields({ draft, patch }: Props) {
  const { options, set } = useMongoOptions({ draft, patch });
  const { ignored } = readMongoOptions(options.uriOptions);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <Toggle
          data-testid="mongo-readonly-toggle"
          label="Read-only connection"
          checked={isMongoReadOnly(draft)}
          onChange={e => set({ readOnly: e.target.checked })}
        />
        <span className="field__hint">
          Refuses writes in Darang. Pair it with a user that has only the read role on the server.
        </span>
      </div>
      <div className="flex flex-col gap-1">
        <Toggle
          data-testid="mongo-confirm-toggle"
          label="Ask before dangerous commands"
          checked={asksBeforeDangerous(draft)}
          onChange={e => set({ confirmDangerous: e.target.checked })}
        />
        <span className="field__hint">
          Drops, writes to every document, user and server administration.
        </span>
      </div>
      <Input
        label="Connection options"
        value={options.uriOptions ?? ''}
        onChange={e => set({ uriOptions: e.target.value })}
        placeholder="replicaSet=rs0&readPreference=secondaryPreferred"
        className="font-mono text-xs"
        spellCheck={false}
        hint="As in a URI, after the question mark."
        error={ignored.length > 0 ? `Not used: ${ignored.join(', ')}.` : undefined}
      />
    </div>
  );
}

export function mongoCredentialHints(draft: DbDraft) {
  return mongoAuthMechanism(draft) === 'PLAIN'
    ? { userHint: 'Your LDAP user name.' }
    : { userHint: 'Leave empty when the server asks for no sign-in.' };
}
