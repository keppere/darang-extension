import { baseNameOf } from './fileGrants';
import type { FillProblem, SignInField } from './variables';

const reference = (name: string): string => `{{${name}}}`;
const references = (names: readonly string[]): string => names.map(reference).join(', ');

const SIGN_IN_FIELDS: Record<SignInField, string> = {
  'key-name': 'the name of the API key',
  'key-value': 'the API key',
  token: 'the token',
  'sign-in-address': 'the sign-in address',
  'token-address': 'the token address',
  'client-id': 'the client ID',
  'user-name': 'the user name',
  'signing-key': 'the key',
  'access-key-id': 'the access key ID',
  'secret-access-key': 'the secret access key',
  region: 'the region',
  service: 'the service',
  'consumer-key': 'the consumer key'
};

/** What to tell the user about a template that cannot be filled in. */
export function fillProblemText(problem: FillProblem): string {
  switch (problem.kind) {
    case 'unknown-variable':
      return `${reference(problem.name)} has no value.`;
    case 'variable-loop':
      return new Set(problem.names).size === 1
        ? `${reference(problem.names[0])} uses itself.`
        : `These variables use each other: ${references(problem.names)}.`;
    case 'variable-too-deep':
      return `Too many variables inside variables: ${references(problem.names)}.`;
    case 'too-large':
      return 'The text is too large once its variables are filled in.';
    case 'invalid-header-name':
      return 'A header name can hold letters, digits and hyphens, but no spaces.';
    case 'reserved-header':
      return `Darang sets the ${problem.name} header itself.`;
    case 'invalid-header-value':
      return 'A header value cannot hold line breaks or characters outside Latin-1.';
    case 'invalid-url':
      return 'This is not a valid URL.';
    case 'invalid-method':
      return 'This is not a method Darang can send.';
    case 'file-not-picked':
      return problem.path === ''
        ? 'Choose a file to send.'
        : `Pick "${baseNameOf(problem.path)}" again: Darang only uses files you picked on this device.`;
    case 'unsupported-body':
      return 'This version of Darang cannot send this kind of body.';
    case 'unsupported-scheme':
      return 'The URL must start with http:// or https://, or with ws:// or wss:// for a WebSocket.';
    case 'invalid-protocol':
      return 'A protocol of a WebSocket is one word, without spaces or commas. Check them under Settings.';
    case 'credentials-in-url':
      return 'Leave the user name and password out of the URL. Use a sign-in with a secret instead.';
    case 'invalid-host-value':
      return problem.names.length > 0
        ? `${references(problem.names)} holds characters that a host cannot have.`
        : 'The host holds characters it cannot have.';
    case 'secret-in-host':
      return `${references(problem.names)} is a secret or a captured value, and a host is visible on the network.`;
    case 'secret-in-name':
      return `${references(problem.names)} is a secret or a captured value, and header names are not hidden.`;
    case 'dot-segment':
      return 'A variable turns part of the path into "." or "..", which would lead to another address.';
    case 'unsupported-sign-in':
      return 'This version of Darang does not know this way to sign in.';
    case 'sign-in-incomplete':
      return `Enter ${SIGN_IN_FIELDS[problem.missing]} of the sign-in.`;
    case 'sign-in-needs-environment':
      return 'Choose an environment first: the sign-in is kept with it.';
    case 'not-signed-in':
      return 'Sign in first.';
    case 'unsafe-sign-in-address':
      return 'The sign-in address must start with https://. Only one on this device may use http://.';
    case 'sign-in-field-in-address':
      return `Leave "${problem.name}" out of the sign-in address: Darang sets what the provider is asked for.`;
    case 'literal-credential':
      return `The value of ${reference(problem.name)} for this request would be saved as plain text. Make it a reference to a secret, such as {{otherSecret}}.`;
    case 'empty-credential':
      return `This request has an empty value of its own for ${reference(problem.name)}, which is a secret of the environment. Enter a reference to a secret, or remove the value to use the environment's.`;
    case 'invalid-redirect-address':
      return 'The redirect address must be on this device and name a port, such as http://127.0.0.1:8080/callback.';
    default:
      return problem satisfies never;
  }
}
