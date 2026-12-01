export const MAX_ZIP_ENTRY = 64 * 1024 * 1024;

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const STORED = 0;
const DEFLATED = 8;

export class ZipError extends Error {
  constructor(
    readonly reason: "not-zip" | "damaged" | "too-large" | "unsupported",
  ) {
    super(reason);
    this.name = "ZipError";
  }
}

export function isZip(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

async function inflate(
  data: Uint8Array<ArrayBuffer>,
  expected: number,
): Promise<Uint8Array> {
  const reader = new Blob([data])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"))
    .getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    let step: Awaited<ReturnType<typeof reader.read>>;
    try {
      step = await reader.read();
    } catch {
      throw new ZipError("damaged");
    }
    if (step.done) break;
    total += step.value.length;
    if (total > expected || total > MAX_ZIP_ENTRY) {
      await reader.cancel();
      throw new ZipError("too-large");
    }
    chunks.push(step.value);
  }

  if (total !== expected) throw new ZipError("damaged");
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

export async function readZipEntry(
  bytes: Uint8Array<ArrayBuffer>,
  wanted: string,
): Promise<Uint8Array | null> {
  if (bytes.length < 22) throw new ZipError("not-zip");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let end = -1;
  for (
    let index = bytes.length - 22;
    index >= Math.max(0, bytes.length - 22 - 0xffff);
    index -= 1
  ) {
    if (view.getUint32(index, true) === END_OF_DIRECTORY) {
      end = index;
      break;
    }
  }
  if (end < 0) throw new ZipError("not-zip");

  const count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);

  for (let entry = 0; entry < count; entry += 1) {
    if (
      offset + 46 > bytes.length ||
      view.getUint32(offset, true) !== DIRECTORY_ENTRY
    )
      throw new ZipError("damaged");

    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = new TextDecoder().decode(
      bytes.subarray(offset + 46, offset + 46 + nameLength),
    );
    offset += 46 + nameLength + extraLength + commentLength;
    if (name !== wanted) continue;

    if (flags & 0x1) throw new ZipError("unsupported");
    if (
      size > MAX_ZIP_ENTRY ||
      compressedSize === 0xffffffff ||
      size === 0xffffffff
    )
      throw new ZipError("too-large");
    if (
      localOffset + 30 > bytes.length ||
      view.getUint32(localOffset, true) !== LOCAL_HEADER
    )
      throw new ZipError("damaged");

    const start =
      localOffset +
      30 +
      view.getUint16(localOffset + 26, true) +
      view.getUint16(localOffset + 28, true);
    if (start + compressedSize > bytes.length) throw new ZipError("damaged");
    const data = bytes.slice(start, start + compressedSize);

    if (method === STORED) {
      if (compressedSize !== size) throw new ZipError("damaged");
      return data;
    }
    if (method === DEFLATED) return inflate(data, size);
    throw new ZipError("unsupported");
  }

  return null;
}
