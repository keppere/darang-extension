/**
 * Loopback comparisons for -R forwards. Kept free of ssh2 and net so they are unit-testable.
 */

/** An IPv4-mapped or -compatible IPv6 form (`::ffff:127.0.0.1`, `::ffff:7f00:1`, `::127.0.0.1`) as dotted IPv4. */
function toDottedIpv4(ip: string): string | null {
  const dotted = ip.match(/^::(?:ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (dotted) return dotted[1];
  const hex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
  }
  return null;
}

/** Whether a numeric peer address (a connected socket's `remoteAddress`) is on this machine. */
export function isLoopbackAddress(ip: string | undefined | null): boolean {
  if (!ip) return false;
  let v = ip.trim().toLowerCase();
  if (v === '::1' || v === '0:0:0:0:0:0:0:1') return true;
  v = toDottedIpv4(v) ?? v;
  const m = v.match(/^(\d{1,3})\.\d{1,3}\.\d{1,3}\.\d{1,3}$/);
  return m ? Number(m[1]) === 127 : false;
}

/**
 * Whether the address a connection arrived on (`destIP` of a forwarded-tcpip channel) is the
 * address the rule bound. Loopback spellings (`localhost`, `127.x`, `::1`, mapped forms) are
 * interchangeable in both directions, because sshd decides which one it reports.
 */
export function bindAddressMatches(bind: string, destIP: string): boolean {
  const norm = (a: string): string => {
    const v = a.trim().toLowerCase();
    if (v === 'localhost' || isLoopbackAddress(v)) return 'loopback';
    return toDottedIpv4(v) ?? v;
  };
  return norm(bind) === norm(destIP);
}
