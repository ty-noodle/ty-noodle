type ArchiveFile = { name: string; blob: Blob };

const crcTable = Array.from({ length: 256 }, (_, i) => {
  let value = i;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// Stored ZIP entries: PNG is already compressed. One download avoids browsers
// blocking the second and subsequent page downloads. UTF-8 preserves Thai names.
export async function createImageArchive(files: ArchiveFile[]): Promise<Blob> {
  const parts: BlobPart[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  const names = new Set<string>();
  for (const file of files) {
    if (names.has(file.name)) throw new Error("ชื่อรูปซ้ำในไฟล์ ZIP");
    names.add(file.name);
    const name = new TextEncoder().encode(file.name);
    const crc = crc32(new Uint8Array(await file.blob.arrayBuffer()));
    const local = new Uint8Array(30 + name.length);
    const header = new DataView(local.buffer);
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(6, 0x800, true);
    header.setUint16(12, 0x21, true); // DOS date: 1980-01-01
    header.setUint32(14, crc, true);
    header.setUint32(18, file.blob.size, true);
    header.setUint32(22, file.blob.size, true);
    header.setUint16(26, name.length, true);
    local.set(name, 30);
    parts.push(local, file.blob);
    const entry = new Uint8Array(46 + name.length);
    const directory = new DataView(entry.buffer);
    directory.setUint32(0, 0x02014b50, true);
    directory.setUint16(4, 20, true);
    directory.setUint16(6, 20, true);
    directory.setUint16(8, 0x800, true);
    directory.setUint16(14, 0x21, true);
    directory.setUint32(16, crc, true);
    directory.setUint32(20, file.blob.size, true);
    directory.setUint32(24, file.blob.size, true);
    directory.setUint16(28, name.length, true);
    directory.setUint32(42, offset, true);
    entry.set(name, 46);
    central.push(entry);
    offset += local.length + file.blob.size;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  const end = new Uint8Array(22);
  const footer = new DataView(end.buffer);
  footer.setUint32(0, 0x06054b50, true);
  footer.setUint16(8, files.length, true);
  footer.setUint16(10, files.length, true);
  footer.setUint32(12, central.reduce((size, entry) => size + entry.length, 0), true);
  footer.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: "application/zip" });
}
