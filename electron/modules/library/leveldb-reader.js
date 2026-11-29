// Read-only LevelDB reader, enough to pull another app's data out of its
// database without a native module. It reads every table and log file and keeps
// the newest write of each key, so no manifest or lock is needed.
const fs = require("fs-extra");
const path = require("path");

const LOG_BLOCK_SIZE = 32768;
const TABLE_MAGIC = Buffer.from("57fb808b247547db", "hex");

function readVarint(buffer, offset) {
  let value = 0;
  let scale = 1;
  for (let index = offset; index < buffer.length && index < offset + 10; index++) {
    const byte = buffer[index];
    value += (byte & 0x7f) * scale;
    if (byte < 0x80) return [value, index + 1];
    scale *= 128;
  }
  throw new Error("Malformed varint");
}

function snappyDecompress(input) {
  const [length, start] = readVarint(input, 0);
  let position = start;
  const output = Buffer.alloc(length);
  let written = 0;
  while (position < input.length) {
    const tag = input[position++];
    let size;
    let offset;
    if ((tag & 3) === 0) {
      size = tag >> 2;
      if (size >= 60) {
        const bytes = size - 59;
        size = input.readUIntLE(position, bytes);
        position += bytes;
      }
      size += 1;
      if (written + size > length) throw new Error("Malformed snappy data");
      input.copy(output, written, position, position + size);
      position += size;
      written += size;
      continue;
    }
    if ((tag & 3) === 1) {
      size = ((tag >> 2) & 7) + 4;
      offset = ((tag >> 5) << 8) | input[position++];
    } else if ((tag & 3) === 2) {
      size = (tag >> 2) + 1;
      offset = input.readUInt16LE(position);
      position += 2;
    } else {
      size = (tag >> 2) + 1;
      offset = input.readUInt32LE(position);
      position += 4;
    }
    if (!offset || offset > written || written + size > length)
      throw new Error("Malformed snappy data");
    // Copies may overlap their own output, so go byte by byte
    for (let index = 0; index < size; index++, written++)
      output[written] = output[written - offset];
  }
  return output;
}

function blockEntries(block) {
  const restarts = block.readUInt32LE(block.length - 4);
  const end = block.length - 4 - restarts * 4;
  const entries = [];
  let position = 0;
  let key = Buffer.alloc(0);
  while (position < end) {
    let shared, unshared, valueLength;
    [shared, position] = readVarint(block, position);
    [unshared, position] = readVarint(block, position);
    [valueLength, position] = readVarint(block, position);
    key = Buffer.concat([
      key.subarray(0, shared),
      block.subarray(position, position + unshared),
    ]);
    position += unshared;
    entries.push([key, block.subarray(position, position + valueLength)]);
    position += valueLength;
  }
  return entries;
}

function readBlock(file, handle) {
  const [offset, position] = readVarint(handle, 0);
  const [size] = readVarint(handle, position);
  const data = file.subarray(offset, offset + size);
  const compression = file[offset + size];
  if (compression === 0) return data;
  if (compression === 1) return snappyDecompress(data);
  throw new Error("Unsupported block compression");
}

function* tableRecords(file) {
  if (file.length < 48 || !file.subarray(file.length - 8).equals(TABLE_MAGIC))
    throw new Error("Not a LevelDB table");
  const footer = file.subarray(file.length - 48);
  const [, metaEnd] = readVarint(footer, 0);
  const [, metaHandleEnd] = readVarint(footer, metaEnd);
  for (const [, handle] of blockEntries(
    readBlock(file, footer.subarray(metaHandleEnd))
  )) {
    for (const [internalKey, value] of blockEntries(readBlock(file, handle))) {
      const trailer = internalKey.readBigUInt64LE(internalKey.length - 8);
      yield {
        key: internalKey.subarray(0, internalKey.length - 8),
        sequence: trailer >> 8n,
        deleted: (trailer & 0xffn) === 0n,
        value,
      };
    }
  }
}

function* logRecords(file) {
  let pending = [];
  for (let block = 0; block < file.length; block += LOG_BLOCK_SIZE) {
    let position = block;
    const blockEnd = Math.min(block + LOG_BLOCK_SIZE, file.length);
    while (position + 7 <= blockEnd) {
      const length = file.readUInt16LE(position + 4);
      const type = file[position + 6];
      const data = file.subarray(position + 7, position + 7 + length);
      position += 7 + length;
      if (type === 0 || position > blockEnd) break;
      // FULL and FIRST start a record; MIDDLE and LAST continue it
      if (type === 1 || type === 2) pending = [data];
      else pending.push(data);
      if (type === 1 || type === 4) {
        yield* batchRecords(Buffer.concat(pending));
        pending = [];
      }
    }
  }
}

function* batchRecords(batch) {
  if (batch.length < 12) return;
  const sequence = batch.readBigUInt64LE(0);
  const count = batch.readUInt32LE(8);
  let position = 12;
  for (let index = 0; index < count && position < batch.length; index++) {
    const deleted = batch[position++] === 0;
    let keyLength, valueLength;
    [keyLength, position] = readVarint(batch, position);
    const key = batch.subarray(position, position + keyLength);
    position += keyLength;
    let value = null;
    if (!deleted) {
      [valueLength, position] = readVarint(batch, position);
      value = batch.subarray(position, position + valueLength);
      position += valueLength;
    }
    yield { key, sequence: sequence + BigInt(index), deleted, value };
  }
}

/**
 * Latest value of every live key whose UTF-8 form passes `filter`. Files that
 * can't be parsed are skipped, not fatal. `unreadable` lists files that exist
 * but couldn't be opened: on Windows LevelDB holds its live log exclusively,
 * so the owning app is still running and the newest writes are missing.
 */
async function readLevelDB(directory, filter = () => true) {
  const latest = new Map();
  const unreadable = [];
  for (const name of await fs.readdir(directory)) {
    const extension = path.extname(name);
    if (![".ldb", ".sst", ".log"].includes(extension)) continue;
    let file;
    try {
      file = await fs.readFile(path.join(directory, name));
    } catch (error) {
      // A table removed by a compaction since readdir is fine to miss
      if (error.code !== "ENOENT") unreadable.push(name);
      continue;
    }
    try {
      const records = extension === ".log" ? logRecords(file) : tableRecords(file);
      for (const record of records) {
        const key = record.key.toString("utf8");
        if (!filter(key)) continue;
        const current = latest.get(key);
        if (!current || record.sequence > current.sequence)
          latest.set(key, {
            sequence: record.sequence,
            deleted: record.deleted,
            value: record.value && Buffer.from(record.value),
          });
      }
    } catch (error) {
      console.warn(`[leveldb-reader] Skipped ${name}: ${error.message}`);
    }
  }
  const entries = new Map();
  for (const [key, entry] of latest) if (!entry.deleted) entries.set(key, entry.value);
  return { entries, unreadable };
}

module.exports = { readLevelDB, snappyDecompress };
