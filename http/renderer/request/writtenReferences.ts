import type { HttpField, HttpRequestTemplate } from '@ext/http/shared/collection.types';
import {
  headerField,
  SIGN_IN_CREDENTIALS,
  valueField,
  withCredential,
  type CredentialField
} from '@ext/http/shared/credentialFields';

/** The references that now stand where credentials were typed, by their field. */
export type WrittenReferences = ReadonlyMap<CredentialField, string>;

export const NOTHING_WRITTEN: WrittenReferences = new Map();

/** What the user agreed to send, and what saving the typed credentials may change of it. */
export interface AgreedRequest {
  /** With the sign-in it goes with, which can be that of a folder. */
  request: HttpRequestTemplate;
  values?: HttpField[];
}

/** A request as it has to be once its typed credentials are saved. Any other difference was made by somebody else. */
export function withReferences(
  { request, values }: AgreedRequest,
  written: WrittenReferences
): AgreedRequest {
  let { auth } = request;
  for (const field of SIGN_IN_CREDENTIALS) {
    const reference = written.get(field);
    if (auth && reference !== undefined) auth = withCredential(auth, reference, field);
  }
  return {
    request: {
      ...request,
      auth,
      headers: request.headers.map(header => ({
        ...header,
        value: written.get(headerField(header.id)) ?? header.value
      }))
    },
    values: values?.map(value => ({
      ...value,
      value: written.get(valueField(value.id)) ?? value.value
    }))
  };
}
