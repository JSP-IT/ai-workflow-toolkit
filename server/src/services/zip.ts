import { inflateRawSync } from 'node:zlib';

/** Reads one file from a ZIP archive, which is what a Word document is. Has a limit, because a small archive can hold a huge file. */
export function readZipEntry(archive: Buffer, name: string, maxBytes: number): Buffer | null {
  let end = archive.length - 22;
  while (end >= 0 && archive.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) return null;
  const count = archive.readUInt16LE(end + 10);
  let at = archive.readUInt32LE(end + 16);
  for (let i = 0; i < count && at + 46 <= archive.length && archive.readUInt32LE(at) === 0x02014b50; i++) {
    const method = archive.readUInt16LE(at + 10);
    const size = archive.readUInt32LE(at + 20);
    const [nameLength, extra, comment] = [archive.readUInt16LE(at + 28), archive.readUInt16LE(at + 30), archive.readUInt16LE(at + 32)];
    const local = archive.readUInt32LE(at + 42);
    if (archive.toString('utf8', at + 46, at + 46 + nameLength) === name) {
      const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
      const data = archive.subarray(start, start + size);
      if (method === 0) return data.length <= maxBytes ? data : null;
      return method === 8 ? inflateRawSync(data, { maxOutputLength: maxBytes }) : null;
    }
    at += 46 + nameLength + extra + comment;
  }
  return null;
}
