import type { RedirectStop } from './redirects';

export function redirectStopText(stop: RedirectStop): string {
  switch (stop) {
    case 'too-many-redirects':
      return 'There were too many redirects, so Darang stopped at this one. The server may be sending requests in a circle.';
    case 'invalid-location':
      return 'This redirect was not followed: it does not lead to a valid address.';
    case 'unsupported-scheme':
      return 'This redirect was not followed: it does not lead to an http:// or https:// address.';
    case 'credentials-in-url':
      return 'This redirect was not followed: its address holds a user name or a password.';
    case 'https-to-http':
      return 'This redirect was not followed: it leads from https:// to http://, where others on the network can read what is sent.';
    case 'other-origin':
      return 'This redirect was not followed: it leads to a server the environment does not name.';
    default:
      return stop satisfies never;
  }
}
