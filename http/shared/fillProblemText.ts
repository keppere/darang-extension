import { baseNameOf } from './fileGrants';
import type { FillProblem } from './variables';

const reference = (name: string): string => `{{${name}}}`;
const references = (names: readonly string[]): string => names.map(reference).join(', ');

/** What to tell the user about a template that cannot be filled in. */
export function fillProblemText(problem: FillProblem): string {
  switch (problem.kind) {
    case 'unknown-variable':
      return `${reference(problem.name)} has no value.`;
    case 'variable-loop':
      return `These variables use each other: ${references(problem.names)}.`;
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
        : `Pick "${baseNameOf(problem.path)}" again: Darang only sends files you picked for this request on this device.`;
    case 'unsupported-body':
      return 'This version of Darang cannot send this kind of body.';
    case 'unsupported-scheme':
      return 'The URL must start with http:// or https://.';
    case 'credentials-in-url':
      return 'Leave the user name and password out of the URL. Use a sign-in with a secret instead.';
    case 'invalid-host-value':
      return problem.names.length > 0
        ? `${references(problem.names)} holds characters that a host cannot have.`
        : 'The host holds characters it cannot have.';
    case 'secret-in-host':
      return `${references(problem.names)} is a secret, and a host is visible on the network.`;
    case 'secret-in-name':
      return `${references(problem.names)} is a secret, and header names are not hidden.`;
    case 'dot-segment':
      return 'A variable turns part of the path into "." or "..", which would lead to another address.';
    default:
      return problem satisfies never;
  }
}
