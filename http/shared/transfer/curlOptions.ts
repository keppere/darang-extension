export const SHORT_VALUE_OPTIONS = new Set([
  'X',
  'H',
  'd',
  'F',
  'u',
  'b',
  'A',
  'e',
  'm',
  'x',
  'U',
  'E',
  'o',
  'w',
  'c',
  'D',
  'T',
  'r',
  'K',
  'y',
  'Y',
  'z',
  'C',
  'P',
  'Q',
  't'
]);

export const SHORT_NOOP_FLAGS = new Set(['s', 'S', 'i', 'v', 'f', 'g', 'N']);

export const LONG_NOOP_FLAGS = new Set([
  '--compressed',
  '--silent',
  '--show-error',
  '--include',
  '--verbose',
  '--fail',
  '--globoff',
  '--no-buffer',
  '--http1.1',
  '--http2',
  '--raw'
]);

export const LONG_CONNECTION_FLAGS = new Set([
  '--insecure',
  '--tlsv1',
  '--tlsv1.0',
  '--tlsv1.1',
  '--tlsv1.2',
  '--tlsv1.3',
  '--ssl-no-revoke'
]);

export const LONG_CONNECTION_VALUE_OPTIONS = new Set([
  '--proxy',
  '--proxy-user',
  '--noproxy',
  '--cert',
  '--key',
  '--cacert',
  '--capath',
  '--pass',
  '--cert-type',
  '--key-type',
  '--resolve',
  '--connect-to',
  '--interface',
  '--ciphers'
]);

export const LONG_VALUE_OPTIONS = new Set([
  '--request',
  '--header',
  '--data',
  '--data-ascii',
  '--data-raw',
  '--data-binary',
  '--data-urlencode',
  '--json',
  '--form',
  '--form-string',
  '--user',
  '--oauth2-bearer',
  '--cookie',
  '--user-agent',
  '--referer',
  '--max-time',
  '--url',
  '--range',
  '--upload-file',
  '--config',
  '--aws-sigv4'
]);

/**
 * Options known to take a value argument that does not map to a Darang request.
 * Consuming their argument keeps filenames or numbers from being mistaken for the URL.
 */
export const LONG_SKIP_VALUE_OPTIONS = new Set([
  '--output',
  '--write-out',
  '--cookie-jar',
  '--dump-header',
  '--speed-time',
  '--speed-limit',
  '--time-cond',
  '--continue-at',
  '--ftp-port',
  '--quote',
  '--telnet-option',
  '--connect-timeout',
  '--retry',
  '--retry-delay',
  '--retry-max-time',
  '--limit-rate',
  '--max-redirs',
  '--output-dir',
  '--trace',
  '--trace-ascii',
  '--stderr',
  '--unix-socket',
  '--dns-servers',
  '--doh-url',
  '--keepalive-time',
  '--local-port',
  '--proto',
  '--proto-default',
  '--proto-redir',
  '--variable'
]);

export const SHORT_SKIP_VALUE_OPTIONS = new Set([
  '-o',
  '-w',
  '-c',
  '-D',
  '-y',
  '-Y',
  '-z',
  '-C',
  '-P',
  '-Q',
  '-t'
]);

export function isExpandOption(name: string): boolean {
  return name.startsWith('--expand-') && name.length > '--expand-'.length;
}
