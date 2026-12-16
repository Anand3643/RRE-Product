/**
 * RRE Tally — a small ZIP writer and reader (deflate, via Node's zlib). Used for company backup files, which any unzip tool can open.
 * The reader checks every entry's CRC and refuses entry names that could land outside the folder they are extracted into.
 */
'use strict';
const fs = require('fs');
const zlib = require('zlib');

let table = null;
function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  if (!table) {
    table = new Int32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; table[n] = c; }
  }
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

const bad = (m) => Object.assign(new Error(m), { code: 'BAD_ZIP' });
const safeName = (n) => !!n && !/^([/\\]|[A-Za-z]:)/.test(n) && !n.split(/[/\\]/).includes('..') && !n.includes('\0');

function dosTime(d) {
  return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
}

/** entries: [{ name, data: Buffer }] -> the ZIP file as a Buffer */
function build(entries, now = new Date()) {
  const { time, date } = dosTime(now);
  const parts = [], central = [];
  let offset = 0;
  if (entries.length > 65000) throw new Error('Too many files for one backup.');
  for (const e of entries) {
    if (!safeName(e.name)) throw new Error(`Unsafe file name in backup: ${e.name}`);
    const name = Buffer.from(e.name, 'utf8');
    let body = zlib.deflateRawSync(e.data), method = 8;
    if (body.length >= e.data.length) { body = e.data; method = 0; }
    const crc = crc32(e.data);
    if (e.data.length > 0xFFFFFFFE || offset + body.length > 0xFFFFFFFE) throw new Error('This company is larger than 4 GB, which is more than one backup file can hold.');
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(method, 8);
    h.writeUInt16LE(time, 10); h.writeUInt16LE(date, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(e.data.length, 22);
    h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(method, 10);
    c.writeUInt16LE(time, 12); c.writeUInt16LE(date, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(e.data.length, 24);
    c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    parts.push(h, name, body);
    central.push(c, name);
    offset += 30 + name.length + body.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

function findEnd(tail) {
  for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) return i;
  return -1;
}
function parseDirectory(dir, count) {
  const out = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > dir.length || dir.readUInt32LE(p) !== 0x02014b50) throw bad('The ZIP file is incomplete or damaged (file list).');
    const nameLen = dir.readUInt16LE(p + 28);
    out.push({
      method: dir.readUInt16LE(p + 10), crc: dir.readUInt32LE(p + 16), csize: dir.readUInt32LE(p + 20), size: dir.readUInt32LE(p + 24),
      offset: dir.readUInt32LE(p + 42), name: dir.toString('utf8', p + 46, p + 46 + nameLen)
    });
    p += 46 + nameLen + dir.readUInt16LE(p + 30) + dir.readUInt16LE(p + 32);
  }
  return out;
}
function inflate(e, body) {
  let data;
  if (e.method === 0) data = Buffer.from(body);
  else if (e.method === 8) { try { data = zlib.inflateRawSync(body, { maxOutputLength: Math.max(1, e.size) }); } catch (x) { throw bad(`The ZIP file is damaged (${e.name}).`); } }
  else throw bad(`The ZIP file uses a compression this program does not read (${e.name}).`);
  if (data.length !== e.size || crc32(data) !== e.crc) throw bad(`The ZIP file is damaged (${e.name} does not match its checksum).`);
  return data;
}

/** A whole ZIP in memory -> Map(name -> Buffer). Throws if anything is incomplete or altered. */
function read(buf) {
  if (buf.length < 22) throw bad('This is not a ZIP file.');
  const at = findEnd(buf.subarray(Math.max(0, buf.length - 66000)));
  if (at < 0) throw bad('The ZIP file is incomplete or damaged.');
  const end = Math.max(0, buf.length - 66000) + at;
  const count = buf.readUInt16LE(end + 10), dsize = buf.readUInt32LE(end + 12), doff = buf.readUInt32LE(end + 16);
  if (doff + dsize > buf.length) throw bad('The ZIP file is incomplete or damaged.');
  const out = new Map();
  for (const e of parseDirectory(buf.subarray(doff, doff + dsize), count)) {
    if (e.name.endsWith('/')) continue;
    if (!safeName(e.name)) throw bad(`The ZIP file contains an unsafe file name (${e.name}).`);
    if (e.offset + 30 > buf.length || buf.readUInt32LE(e.offset) !== 0x04034b50) throw bad('The ZIP file is damaged.');
    const start = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
    if (start + e.csize > buf.length) throw bad('The ZIP file is incomplete.');
    out.set(e.name, inflate(e, buf.subarray(start, start + e.csize)));
  }
  return out;
}

/** One entry of a ZIP on disk, without reading the rest of the file (used to list backups). null when there is no such entry. */
function readEntry(file, name) {
  const fd = fs.openSync(file, 'r');
  try {
    const len = fs.fstatSync(fd).size;
    const get = (off, n) => { const b = Buffer.alloc(n); if (fs.readSync(fd, b, 0, n, off) !== n) throw bad('The ZIP file is incomplete.'); return b; };
    if (len < 22) throw bad('This is not a ZIP file.');
    const tailAt = Math.max(0, len - 66000), tail = get(tailAt, len - tailAt), at = findEnd(tail);
    if (at < 0) throw bad('The ZIP file is incomplete or damaged.');
    const count = tail.readUInt16LE(at + 10), dsize = tail.readUInt32LE(at + 12), doff = tail.readUInt32LE(at + 16);
    if (doff + dsize > len) throw bad('The ZIP file is incomplete or damaged.');
    const e = parseDirectory(get(doff, dsize), count).find((x) => x.name === name);
    if (!e) return null;
    const h = get(e.offset, 30);
    return inflate(e, get(e.offset + 30 + h.readUInt16LE(26) + h.readUInt16LE(28), e.csize));
  } finally { fs.closeSync(fd); }
}

module.exports = { build, read, readEntry, crc32 };
