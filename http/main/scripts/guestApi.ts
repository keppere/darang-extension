/** What the guest API is given besides the function that calls the host. */
export interface GuestInput {
  phase: 'before' | 'after';
  reply?: { status: number; statusText: string; timeMs: number };
  iteration?: number;
  row: [name: string, value: string][];
}

/**
 * The API of a script, as it runs inside the interpreter before the user's code. It is a constant: what differs from
 * one script to the next arrives as arguments, never as source text. Evaluates to a function of the host's `call` and
 * a `GuestInput` as JSON, which returns the function that explains a thrown value.
 *
 * It holds no state that matters and guards nothing. A script can break its own copy of it, or reach `host` through a
 * changed prototype, and gets no further than the checks in `hostCalls.ts`. Texts cross as JSON, because the
 * interpreter's binding ends a text at NUL and loses lone surrogates.
 */
export const GUEST_API = String.raw`(function (host, inputJson) {
  'use strict';
  const { stringify, parse } = JSON;
  const { freeze, defineProperty, fromEntries } = Object;
  const globals = globalThis;
  const { SyntaxError: BadSyntax } = globals;
  const input = parse(inputJson);

  function call(name, a, b, c, d) {
    const pass = value => (typeof value === 'string' ? stringify(value) : value);
    const answer = host(pass(name), pass(a), pass(b), pass(c), pass(d));
    return typeof answer === 'string' ? parse(answer) : answer;
  }

  function textOf(value, what) {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return '' + value;
    throw new TypeError(what + ' must be a text, a number or a boolean.');
  }

  function bytesOf(value, what) {
    if (typeof value === 'string') return value;
    if (value instanceof ArrayBuffer) return value;
    if (ArrayBuffer.isView(value)) {
      return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice().buffer;
    }
    throw new TypeError(what + ' must be a text or bytes.');
  }

  function define(name, value) {
    defineProperty(globals, name, { value, writable: true, configurable: true, enumerable: false });
  }

  function explain(thrown) {
    let text = '';
    let stack = '';
    if (typeof thrown === 'object' && thrown !== null && 'message' in thrown) {
      const name = '' + thrown.name;
      text = '' + thrown.message;
      if (name !== 'Error' && name !== 'undefined') text = name + ': ' + text;
      stack = '' + thrown.stack;
    } else {
      text = shown(thrown);
    }
    return { text, stack };
  }

  function shown(value) {
    if (typeof value === 'string') return value;
    if (typeof value === 'function') return '[function ' + value.name + ']';
    if (typeof value !== 'object' || value === null) return String(value);
    if (value instanceof Error) {
      const { text, stack } = explain(value);
      return text + '\n' + stack;
    }
    try {
      const json = stringify(value);
      if (typeof json === 'string') return json;
    } catch {
      // A loop or a BigInt in it, or its own toJSON failed.
    }
    try {
      return String(value);
    } catch {
      return '[object]';
    }
  }

  const headersOf = of => ({
    get: name => call('header', of, textOf(name, 'The name of a header')),
    getAll: name => call('all-headers', of, textOf(name, 'The name of a header'))
  });

  if (input.phase === 'before') {
    const headers = {
      ...headersOf('request'),
      set(name, value) {
        call('set-header', textOf(name, 'The name of a header'), textOf(value, 'The value of a header'));
      },
      remove(name) {
        call('remove-header', textOf(name, 'The name of a header'));
      }
    };
    define('request', freeze({
      headers: freeze(headers),
      get method() { return call('method'); },
      set method(value) { call('set-method', textOf(value, 'The method')); },
      get url() { return call('url'); },
      set url(value) { call('set-url', textOf(value, 'The URL')); },
      get body() { return call('request-body'); },
      set body(value) {
        if (value === undefined || value === null) call('remove-body');
        else call('set-body', textOf(value, 'The body'));
      }
    }));
  } else {
    define('request', freeze({
      headers: freeze(headersOf('request')),
      get method() { return call('method'); },
      get url() { return call('url'); },
      get body() { return call('request-body'); }
    }));
    const { status, statusText, timeMs } = input.reply;
    let body;
    const text = () => (body ??= call('reply-body'));
    define('response', freeze({
      status,
      statusText,
      time: timeMs,
      headers: freeze(headersOf('reply')),
      text,
      json() {
        const json = text();
        try {
          return parse(json);
        } catch (error) {
          // The interpreter's own limits are no fault of the text.
          if (!(error instanceof BadSyntax) || error.message === 'stack overflow') throw error;
          throw new BadSyntax('The reply cannot be read as JSON: ' + error.message);
        }
      }
    }));
    define('check', function check(name, condition) {
      const id = '' + call('open-check', textOf(name, 'The name of a check'));
      const pass = value => {
        call('close-check', id, value ? 'passed' : 'failed', '');
        return !!value;
      };
      const fail = error => {
        let reason = 'It threw a value that cannot be shown.';
        try {
          reason = explain(error).text;
        } catch {
          // The value's own code failed.
        }
        call('close-check', id, 'failed', reason);
        return false;
      };
      let value = condition;
      try {
        if (typeof condition === 'function') value = condition();
        if (typeof value === 'object' && value !== null && typeof value.then === 'function') {
          return Promise.resolve(value).then(pass, fail);
        }
      } catch (error) {
        return fail(error);
      }
      return pass(value);
    });
  }

  const variableName = name => textOf(name, 'The name of a variable');
  define('variables', freeze({
    get: name => call('variable', variableName(name)),
    has: name => call('has-variable', variableName(name)),
    set(name, value) {
      call('set-variable', variableName(name), textOf(value, 'The value of a variable'));
    },
    remove(name) {
      call('remove-variable', variableName(name));
    }
  }));

  define('run', freeze({ iteration: input.iteration, row: freeze(fromEntries(input.row)) }));

  const logger = level => (...values) => {
    let line = '';
    for (let i = 0; i < values.length; i++) line += (i > 0 ? ' ' : '') + shown(values[i]);
    call('log', level, line);
  };
  define('console', freeze({
    log: logger('log'),
    info: logger('info'),
    warn: logger('warn'),
    error: logger('error')
  }));

  define('hash', function hash(algorithm, data, encoding = 'hex') {
    return call('hash', textOf(algorithm, 'The algorithm'), bytesOf(data, 'What is hashed'), textOf(encoding, 'The encoding'));
  });
  define('hmac', function hmac(algorithm, key, data, encoding = 'hex') {
    return call(
      'hmac',
      textOf(algorithm, 'The algorithm'),
      bytesOf(key, 'The key'),
      bytesOf(data, 'What is signed'),
      textOf(encoding, 'The encoding')
    );
  });
  define('btoa', text => call('btoa', textOf(text, 'The text')));
  define('atob', text => call('atob', textOf(text, 'The text')));

  define('crypto', freeze({
    randomUUID: () => call('uuid'),
    getRandomValues(array) {
      if (!ArrayBuffer.isView(array) || array instanceof DataView ||
          array instanceof Float32Array || array instanceof Float64Array ||
          (typeof Float16Array === 'function' && array instanceof Float16Array)) {
        throw new TypeError('getRandomValues fills an array of integers.');
      }
      if (array.byteLength > 0) {
        const bytes = new Uint8Array(call('random-bytes', '' + array.byteLength));
        new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(bytes);
      }
      return array;
    }
  }));

  define('TextEncoder', class TextEncoder {
    get encoding() { return 'utf-8'; }
    encode(text = '') {
      const plain = '' + text;
      return plain === '' ? new Uint8Array(0) : new Uint8Array(call('encode', plain));
    }
  });
  define('TextDecoder', class TextDecoder {
    #flags;
    constructor(encoding = 'utf-8', { fatal = false, ignoreBOM = false } = {}) {
      if (!/^\s*utf-?8\s*$/i.test(encoding)) throw new RangeError('Only UTF-8 can be read.');
      this.#flags = (fatal ? 'fatal ' : '') + (ignoreBOM ? 'keep-bom' : '');
    }
    get encoding() { return 'utf-8'; }
    decode(bytes) {
      if (bytes === undefined) return '';
      if (typeof bytes === 'string') throw new TypeError('What is decoded must be bytes.');
      const buffer = bytesOf(bytes, 'What is decoded');
      return buffer.byteLength === 0 ? '' : call('decode', buffer, this.#flags);
    }
  });

  // There is no one to share memory with.
  delete globals.SharedArrayBuffer;

  return function (thrown) {
    const { text, stack } = explain(thrown);
    call('explain', text, stack);
  };
})`;
