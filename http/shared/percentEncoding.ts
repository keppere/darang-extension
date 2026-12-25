const encoder = new TextEncoder();

/** `text` with every run that `unsafe` (a global expression) matches written as `%XX` bytes of its UTF-8 form. */
export function percentEncode(text: string, unsafe: RegExp): string {
  return text.replace(unsafe, run =>
    [...encoder.encode(run)]
      .map(byte => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`)
      .join('')
  );
}

const NOT_UNRESERVED = /[^A-Za-z0-9\-._~]+/g;
const NOT_FORM_SAFE = /[^A-Za-z0-9\-._* ]+/g;

/** A value inside a path or a query: nothing in it can end its segment or parameter. */
export const encodeUrlValue = (text: string): string => percentEncode(text, NOT_UNRESERVED);

/** A name or value of an `application/x-www-form-urlencoded` body. */
export const encodeFormValue = (text: string): string =>
  percentEncode(text, NOT_FORM_SAFE).replaceAll(' ', '+');
