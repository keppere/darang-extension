import { gunzipSync, gzipSync } from 'node:zlib';

// A `.dxt` package is a gzip-compressed POSIX ustar archive (docs/RUNTIME_EXTENSIONS_PLAN.md §9, P0 change 7). This
// module reads and writes only what our packer produces: regular files and folders, names up to 255 bytes. It imports
// nothing but `node:zlib`, so `scripts/extensions/build.mjs` can load it with Node's type stripping.

const BLOCK = 512;

export interface ArchiveLimits {
  /** Most entries (files and folders) one archive may hold. */
  maxEntries: number;
  /** Most bytes the files may add up to once decompressed. */
  maxTotalBytes: number;
}

export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
  maxEntries: 5000,
  maxTotalBytes: 512 * 1024 * 1024
};

export interface ArchiveFile {
  path: string;
  data: Buffer;
}

function readString(header: Buffer, offset: number, length: number): string {
  const field = header.subarray(offset, offset + length);
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? length : end).toString('utf8');
}

function readOctal(header: Buffer, offset: number, length: number): number {
  const text = readString(header, offset, length).trim();
  if (!/^[0-7]+$/.test(text)) throw new Error('Corrupt package archive: bad number field.');
  return parseInt(text, 8);
}

function checksumOf(header: Buffer): number {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i];
  return sum;
}

/**
 * zlib's own messages ("incorrect header check", "unexpected end of file") reach the user through "Install from file",
 * so a file that doesn't decompress is named for what it is. Past the cap is the compression-bomb case.
 */
function gunzip(gzipped: Buffer, maxOutputLength: number): Buffer {
  try {
    return gunzipSync(gzipped, { maxOutputLength });
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ERR_BUFFER_TOO_LARGE')
      throw new Error('Package archive is too large.', { cause: err });
    throw new Error('This file is not a Darang extension package, or it is damaged.', {
      cause: err
    });
  }
}

/**
 * Every regular file in a `.dxt` archive, in archive order. Throws on anything else: a link, a device, an extended
 * header, a bad checksum, a path that leaves the package, a duplicate path, or an archive past `limits`. The gunzip
 * itself is capped at `maxTotalBytes` plus header room, so a compression bomb fails before it fills memory.
 */
export function readPackageArchive(
  gzipped: Buffer,
  limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS
): ArchiveFile[] {
  const headerRoom = (limits.maxEntries + 2) * BLOCK * 2;
  const tar = gunzip(gzipped, limits.maxTotalBytes + headerRoom);
  const files: ArchiveFile[] = [];
  const seen = new Set<string>();
  let entries = 0;
  let totalBytes = 0;
  let offset = 0;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every(byte => byte === 0)) return files;
    if (readString(header, 257, 6) !== 'ustar')
      throw new Error('Corrupt package archive: not a ustar header.');
    if (readOctal(header, 148, 8) !== checksumOf(header))
      throw new Error('Corrupt package archive: bad header checksum.');
    entries += 1;
    if (entries > limits.maxEntries) throw new Error('Package archive has too many entries.');

    const prefix = readString(header, 345, 155);
    const name = readString(header, 0, 100);
    const path = (prefix ? `${prefix}/${name}` : name).replace(/\/$/, '');
    const size = readOctal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 0x30);
    offset += BLOCK;

    if (type === '5') {
      // A folder carries no data; one that claims some would make this reader and `tar -t` see different files.
      if (size !== 0) throw new Error(`Corrupt package archive: folder "${path}" has data.`);
      continue;
    }
    if (type !== '0')
      throw new Error(`Package archive holds an entry that is not a regular file: "${path}".`);
    if (!isSafeArchivePath(path))
      throw new Error(`Package archive holds an unsafe path: "${path}".`);
    if (seen.has(path)) throw new Error(`Package archive holds "${path}" twice.`);
    totalBytes += size;
    if (totalBytes > limits.maxTotalBytes)
      throw new Error('Package archive is too large once decompressed.');
    if (offset + size > tar.length) throw new Error('Corrupt package archive: truncated file.');
    seen.add(path);
    files.push({ path, data: tar.subarray(offset, offset + size) });
    offset += Math.ceil(size / BLOCK) * BLOCK;
  }
  throw new Error('Corrupt package archive: no end marker.');
}

const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** Same rule as `isSafePackagePath` (`@host/shared/packageManifest`), repeated so this module stays import-free. */
function isSafeArchivePath(path: string): boolean {
  if (path.length === 0 || path.startsWith('/') || path.includes('\\') || path.includes('\0'))
    return false;
  return path
    .split('/')
    .every(
      segment =>
        segment !== '' &&
        segment !== '.' &&
        segment !== '..' &&
        !segment.includes(':') &&
        !/[. ]$/.test(segment) &&
        !WINDOWS_DEVICE.test(segment)
    );
}

function writeString(header: Buffer, text: string, offset: number, length: number): void {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length > length) throw new Error(`Tar field too long: "${text}".`);
  bytes.copy(header, offset);
}

function writeOctal(header: Buffer, value: number, offset: number, length: number): void {
  writeString(header, `${value.toString(8).padStart(length - 1, '0')}\0`, offset, length);
}

function splitName(path: string): { prefix: string; name: string } {
  if (Buffer.byteLength(path) <= 100) return { prefix: '', name: path };
  for (let cut = path.lastIndexOf('/'); cut > 0; cut = path.lastIndexOf('/', cut - 1)) {
    const prefix = path.slice(0, cut);
    const name = path.slice(cut + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return { prefix, name };
  }
  throw new Error(`Path too long for a package archive: "${path}".`);
}

/**
 * A gzip-compressed ustar archive of `files`, in the given order, with fixed owner, mode and time so the same input
 * gives the same bytes.
 */
export function writePackageArchive(files: readonly ArchiveFile[]): Buffer {
  const blocks: Buffer[] = [];
  for (const file of files) {
    if (!isSafeArchivePath(file.path))
      throw new Error(`Unsafe path for a package archive: "${file.path}".`);
    const header = Buffer.alloc(BLOCK);
    const { prefix, name } = splitName(file.path);
    writeString(header, name, 0, 100);
    writeOctal(header, 0o644, 100, 8);
    writeOctal(header, 0, 108, 8);
    writeOctal(header, 0, 116, 8);
    writeOctal(header, file.data.length, 124, 12);
    writeOctal(header, 0, 136, 12);
    header[156] = 0x30;
    writeString(header, 'ustar\0', 257, 6);
    writeString(header, '00', 263, 2);
    writeString(header, prefix, 345, 155);
    writeOctal(header, checksumOf(header), 148, 8);
    blocks.push(header, file.data, Buffer.alloc((BLOCK - (file.data.length % BLOCK)) % BLOCK));
  }
  blocks.push(Buffer.alloc(BLOCK * 2));
  return gzipSync(Buffer.concat(blocks), { level: 9 });
}
