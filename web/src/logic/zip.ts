// Puts files into one .zip, without compressing them (photos are already compressed).
// Works on Blobs, so a big set of photos doesn't have to fit in memory all at once.

const TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** The plain zip format's limits (4 GB in all, 65,535 files). */
const MAX_BYTES = 0xffffffff;
const MAX_FILES = 0xffff;

export class ZipTooBigError extends Error {}

export class ZipBuilder {
  private parts: BlobPart[] = [];
  private directory: Uint8Array<ArrayBuffer>[] = [];
  private offset = 0;
  private names = new Set<string>();

  constructor(private when = new Date()) {}

  /** Adds a file. If the name is taken, a number is added to it. Returns the name used. */
  async add(name: string, content: string | Blob): Promise<string> {
    const blob = typeof content === 'string' ? new Blob([content]) : content;
    const crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    // Nothing below waits, so files added at the same time can't mix.
    const used = this.freeName(name);
    const path = new TextEncoder().encode(used);
    if (this.directory.length >= MAX_FILES || this.offset + blob.size + path.length + 30 > MAX_BYTES) {
      throw new ZipTooBigError('That is too much for one file. Try again without photos.');
    }
    const d = this.when;
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    // Shared by both headers: version, flags (UTF-8 names), method (stored), time, date, checksum, sizes, name length.
    const common = (view: DataView, at: number) => {
      view.setUint16(at, 20, true);
      view.setUint16(at + 2, 0x0800, true);
      view.setUint16(at + 6, time, true);
      view.setUint16(at + 8, date, true);
      view.setUint32(at + 10, crc, true);
      view.setUint32(at + 14, blob.size, true);
      view.setUint32(at + 18, blob.size, true);
      view.setUint16(at + 22, path.length, true);
    };
    const local = new Uint8Array(30 + path.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    common(localView, 4);
    local.set(path, 30);

    const entry = new Uint8Array(46 + path.length);
    const entryView = new DataView(entry.buffer);
    entryView.setUint32(0, 0x02014b50, true);
    entryView.setUint16(4, 20, true);
    common(entryView, 6);
    entryView.setUint32(42, this.offset, true);
    entry.set(path, 46);

    this.parts.push(local, blob);
    this.directory.push(entry);
    this.offset += local.length + blob.size;
    return used;
  }

  finish(): Blob {
    const size = this.directory.reduce((sum, e) => sum + e.length, 0);
    if (this.offset + size > MAX_BYTES) throw new ZipTooBigError('That is too much for one file. Try again without photos.');
    const end = new Uint8Array(22);
    const view = new DataView(end.buffer);
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(8, this.directory.length, true);
    view.setUint16(10, this.directory.length, true);
    view.setUint32(12, size, true);
    view.setUint32(16, this.offset, true);
    return new Blob([...this.parts, ...this.directory, end], { type: 'application/zip' });
  }

  private freeName(name: string): string {
    const dot = name.lastIndexOf('.');
    let candidate = name;
    // Windows and Macs treat "Van" and "van" as the same name.
    for (let n = 2; this.names.has(candidate.toLowerCase()); n++) candidate = `${name.slice(0, dot)} (${n})${name.slice(dot)}`;
    this.names.add(candidate.toLowerCase());
    return candidate;
  }
}

export interface ZipEntry { name: string; modified: Date; read(): Promise<Blob> }

/** Lists the files in a zip, including one that another program has compressed again. */
export async function readZip(zip: Blob): Promise<ZipEntry[]> {
  const bytes = async (start: number, length: number) => new DataView(await zip.slice(start, start + length).arrayBuffer());
  const tailAt = Math.max(0, zip.size - 66_000);
  const tail = await bytes(tailAt, zip.size - tailAt);
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("That zip can't be read. Try downloading it again.");
  const count = tail.getUint16(end + 10, true);
  const directory = await bytes(tail.getUint32(end + 16, true), tail.getUint32(end + 12, true));
  const entries: ZipEntry[] = [];
  let at = 0;
  for (let i = 0; i < count && at + 46 <= directory.byteLength; i++) {
    const method = directory.getUint16(at + 10, true);
    const time = directory.getUint16(at + 12, true);
    const date = directory.getUint16(at + 14, true);
    const size = directory.getUint32(at + 20, true);
    const nameLength = directory.getUint16(at + 28, true);
    const offset = directory.getUint32(at + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(directory.buffer, at + 46, nameLength));
    entries.push({
      name,
      modified: new Date((date >> 9) + 1980, ((date >> 5) & 15) - 1, date & 31, time >> 11, (time >> 5) & 63, (time & 31) * 2),
      async read() {
        const local = await bytes(offset, 30);
        const start = offset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
        const data = zip.slice(start, start + size);
        if (method === 0) return data;
        if (method !== 8) throw new Error("That zip can't be read. Download it from Dropbox again.");
        return new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
      },
    });
    at += 46 + nameLength + directory.getUint16(at + 30, true) + directory.getUint16(at + 32, true);
  }
  return entries;
}
