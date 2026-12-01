// Read-only LiteDB 4 reader (file format 7), enough to pull another app's data
// out of its database without .NET. The file is 4 KiB pages: data pages hold
// each document as a BSON block, and documents too big for one page continue
// in a chain of extend pages. Index pages aren't needed, since every document
// in the file is read.
const fs = require("fs-extra");

const PAGE_SIZE = 4096;
const PAGE_HEADER_SIZE = 25;
const HEADER_INFO = "** This is a LiteDB file **";
const FILE_VERSION = 7;
const PAGE_TYPE = { data: 4, extend: 5 };
const NO_PAGE = 0xffffffff;

// .NET writes a Guid's first three groups little-endian
function formatGuid(bytes) {
  const hex = Buffer.from([
    bytes[3],
    bytes[2],
    bytes[1],
    bytes[0],
    bytes[5],
    bytes[4],
    bytes[7],
    bytes[6],
    ...bytes.subarray(8, 16),
  ]).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function readBson(buffer) {
  let position = 0;
  const need = size => {
    if (position + size > buffer.length) throw new Error("Truncated BSON");
  };
  const cString = () => {
    const end = buffer.indexOf(0, position);
    if (end === -1) throw new Error("Unterminated BSON name");
    const value = buffer.toString("utf8", position, end);
    position = end + 1;
    return value;
  };
  const document = isArray => {
    need(4);
    const end = position + buffer.readInt32LE(position);
    position += 4;
    const result = isArray ? [] : {};
    while (position < end - 1) {
      need(1);
      const type = buffer[position++];
      const name = cString();
      let value;
      switch (type) {
        case 0x01:
          need(8);
          value = buffer.readDoubleLE(position);
          position += 8;
          break;
        case 0x02: {
          need(4);
          const length = buffer.readInt32LE(position);
          position += 4;
          need(length);
          value = buffer.toString("utf8", position, position + length - 1);
          position += length;
          break;
        }
        case 0x03:
          value = document(false);
          break;
        case 0x04:
          value = document(true);
          break;
        case 0x05: {
          need(5);
          const length = buffer.readInt32LE(position);
          const subtype = buffer[position + 4];
          position += 5;
          need(length);
          const bytes = buffer.subarray(position, position + length);
          value =
            subtype === 0x04 && length === 16 ? formatGuid(bytes) : Buffer.from(bytes);
          position += length;
          break;
        }
        case 0x07:
          need(12);
          value = buffer.toString("hex", position, position + 12);
          position += 12;
          break;
        case 0x08:
          need(1);
          value = buffer[position++] !== 0;
          break;
        case 0x09:
          need(8);
          value = new Date(Number(buffer.readBigInt64LE(position)));
          position += 8;
          break;
        case 0x0a:
        case 0x7f:
        case 0xff:
          value = null;
          break;
        case 0x10:
          need(4);
          value = buffer.readInt32LE(position);
          position += 4;
          break;
        case 0x12:
          need(8);
          value = Number(buffer.readBigInt64LE(position));
          position += 8;
          break;
        case 0x13:
          // .NET decimal; nothing read from these files uses one
          need(16);
          value = null;
          position += 16;
          break;
        default:
          throw new Error(`Unsupported BSON type ${type}`);
      }
      if (isArray) result.push(value);
      else result[name] = value;
    }
    position = end;
    return result;
  };
  return document(false);
}

function pageAt(file, pageId) {
  const start = pageId * PAGE_SIZE;
  if (start + PAGE_SIZE > file.length) return null;
  return file.subarray(start, start + PAGE_SIZE);
}

function readExtendChain(file, firstPageId) {
  const chunks = [];
  const seen = new Set();
  for (let pageId = firstPageId; pageId !== NO_PAGE;) {
    if (seen.has(pageId)) throw new Error("Extend page loop");
    seen.add(pageId);
    const page = pageAt(file, pageId);
    if (!page || page[4] !== PAGE_TYPE.extend) throw new Error("Missing extend page");
    const length = page.readUInt16LE(13);
    chunks.push(page.subarray(PAGE_HEADER_SIZE, PAGE_HEADER_SIZE + length));
    pageId = page.readUInt32LE(9);
  }
  return Buffer.concat(chunks);
}

/**
 * Every document in a LiteDB 4 file. unreadable counts documents that couldn't
 * be decoded, which are left out rather than failing the whole read.
 */
function parseLiteDB(file) {
  const header = pageAt(file, 0);
  if (
    !header ||
    header.toString("latin1", PAGE_HEADER_SIZE, PAGE_HEADER_SIZE + HEADER_INFO.length) !==
      HEADER_INFO
  ) {
    throw new Error("Not a LiteDB file");
  }
  const version = header[PAGE_HEADER_SIZE + HEADER_INFO.length];
  if (version !== FILE_VERSION) throw new Error(`Unsupported LiteDB version ${version}`);

  const documents = [];
  let unreadable = 0;
  for (let pageId = 1; (pageId + 1) * PAGE_SIZE <= file.length; pageId++) {
    const page = pageAt(file, pageId);
    if (page[4] !== PAGE_TYPE.data) continue;
    const count = page.readUInt16LE(13);
    let position = PAGE_HEADER_SIZE;
    for (let index = 0; index < count; index++) {
      if (position + 8 > PAGE_SIZE) break;
      const extendPageId = page.readUInt32LE(position + 2);
      const size = page.readUInt16LE(position + 6);
      const data = page.subarray(position + 8, position + 8 + size);
      position += 8 + size;
      try {
        documents.push(
          readBson(extendPageId === NO_PAGE ? data : readExtendChain(file, extendPageId))
        );
      } catch {
        unreadable++;
      }
    }
  }
  return { documents, unreadable };
}

async function readLiteDB(filename) {
  return parseLiteDB(await fs.readFile(filename));
}

module.exports = { readLiteDB, parseLiteDB, readBson, PAGE_SIZE };
