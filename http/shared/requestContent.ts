import type { HttpRequestTemplate } from './collection.types';
import { inheritsSignIn } from './signIn';

/** Whether replacing a request, or closing the only tab it is in, would lose something. */
export const holdsSomething = ({
  url,
  params,
  headers,
  body,
  auth
}: HttpRequestTemplate): boolean =>
  url.trim() !== '' ||
  params.length + headers.length > 0 ||
  body !== undefined ||
  (!inheritsSignIn(auth) && auth?.kind !== 'none');
