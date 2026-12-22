/**
 * Kubernetes namespace and object naming rules.
 *
 * A namespace is a DNS-1123 label/subdomain (lowercase letters, digits, dashes and dots,
 * up to 253 characters; begins and ends with an alphanumeric character).
 *
 * An object name is a URL path segment in the API: lowercase and uppercase letters,
 * digits, dashes, dots, underscores and colons, up to 253 characters.
 * '.' and '..' are refused to prevent path traversal.
 */
export const NAMESPACE_NAME = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;
export const OBJECT_NAME = /^[-._a-zA-Z0-9:]{1,253}$/;

export function isValidNamespace(ns: string): boolean {
  return typeof ns === 'string' && NAMESPACE_NAME.test(ns);
}

export function isValidObjectName(name: string): boolean {
  return typeof name === 'string' && OBJECT_NAME.test(name) && name !== '.' && name !== '..';
}
