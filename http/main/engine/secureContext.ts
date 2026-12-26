import { createSecureContext, getCACertificates, type SecureContext } from 'node:tls';

/** The certificates of authorities every connection trusts, and one context with just them. */
export interface Trust {
  certificates(): readonly string[];
  context(): SecureContext;
}

export function createTrust(load: () => readonly string[]): Trust {
  let certificates: readonly string[] | undefined;
  let context: SecureContext | undefined;
  const trust: Trust = {
    certificates: () => (certificates ??= load()),
    // It takes more than 10 ms to make.
    context: () => (context ??= createSecureContext({ ca: [...trust.certificates()] }))
  };
  return trust;
}

/** Trusts what Node and this computer trust. Node alone leaves out authorities a company or the user installed. */
export const defaultTrust = (): Trust =>
  createTrust(() => [
    ...new Set([...getCACertificates('default'), ...getCACertificates('system')])
  ]);
