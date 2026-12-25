import type { SecretValue } from '@ext/http/shared/environment';
import type { MarkedText } from '@ext/http/shared/markedText';
import { createSecretFinder, maskSecrets, type SecretFinder } from '@ext/http/shared/secretFinder';

/**
 * The secrets of one send in all the forms it meets. A redirect can put one in a host, which parsing lower-cases: from
 * then on that form counts as the secret too, in every header, error and body.
 */
export class KnownSecrets {
  readonly values: SecretValue[];
  find: SecretFinder;

  constructor(secrets: readonly SecretValue[]) {
    this.values = [...secrets];
    this.find = createSecretFinder(this.values);
  }

  readonly hide = (text: string): string => maskSecrets(text, this.find);

  learnHost({ text, secrets }: MarkedText): void {
    const host = new URL(text).hostname;
    const hostStart = text.indexOf('://') + 3;
    const hostEnd = hostStart + host.length;
    const inHost = secrets.filter(({ start, end }) => start < hostEnd && end > hostStart);
    const names = new Set(inHost.flatMap(span => span.names));
    const forms = [
      ...inHost.map(({ start, end, names: [name] }) => ({
        name,
        value: text.slice(Math.max(start, hostStart), Math.min(end, hostEnd))
      })),
      // Without the rest of the host, a server that repeats it gives it away as well.
      ...this.values
        .filter(({ name }) => names.has(name))
        .map(({ name, value }) => ({ name, value: value.toLowerCase() }))
        .filter(({ value }) => value !== '' && host.includes(value))
    ].filter(({ value }) => !this.values.some(known => known.value === value));
    if (forms.length === 0) return;
    this.learn(forms);
  }

  /** From here on these are secrets too. */
  learn(secrets: readonly SecretValue[]): void {
    this.values.push(...secrets);
    this.find = createSecretFinder(this.values);
  }
}
