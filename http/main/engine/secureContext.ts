import { createSecureContext, getCACertificates, type SecureContext } from 'node:tls';

let trusted: SecureContext | undefined;

/** Trusts what Node and this computer trust. Node alone leaves out authorities a company or the user installed. */
export function defaultSecureContext(): SecureContext {
  trusted ??= createSecureContext({
    ca: [...new Set([...getCACertificates('default'), ...getCACertificates('system')])]
  });
  return trusted;
}
