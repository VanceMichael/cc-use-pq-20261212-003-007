import { createHash } from "node:crypto";

const MAGIC = "SPK2";
const HEADER = 24;
const BLOCK = 20;

export const LIMITS = {
  files: 32,
  file: 8 * 1024 * 1024,
  input: 32 * 1024 * 1024,
  blocks: 2048,
  body: 32 * 1024,
  totalOutput: 16 * 1024 * 1024,
} as const;

type Edition = 1 | 2;
export type Kind = "entry" | "panel" | "card" | "objection" | "decision";

const codes: Kind[] = ["entry", "panel", "card", "objection", "decision"];
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export interface Value {
  kind: Kind;
  data: unknown;
}
export interface Original {
  parcel: number;
  number: number;
  start: number;
  end: number;
  sha: string;
}

export type Failure = "bounds" | "overlap" | "number" | "hash" | "codec" | "text" | "type";
export interface Tape {
  parcel: number;
  edition: Edition;
  sha: string;
  values: Array<{ kind: Kind; data: unknown; ref: Original }>;
  problems: Array<{ number: number; start: number; failure: Failure }>;
}

function sha(bytes: Uint8Array): Buffer {
  return createHash("sha256").update(bytes).digest();
}

function safeInt(value: number, low: number, high: number, subject: string): number {
  if (!Number.isInteger(value) || value < low || value > high) {
    throw new RangeError("invalid " + subject);
  }
  return value;
}

function edition(value: unknown): Edition {
  if (value !== 1 && value !== 2) {
    throw new RangeError("unsupported tape edition");
  }
  return value;
}

export function encodeRuns(payload: Buffer) {
  if (payload.length === 0 || payload.length > LIMITS.body) {
    throw new RangeError("invalid score payload length");
  }
  const output = Buffer.alloc(payload.length * 2);
  let length = 0;
  for (let pos = 0; pos < payload.length;) {
    const code = payload[pos];
    let count = 1;
    while (pos + count < payload.length && payload[pos + count] === code && count < 255) {
      count++;
    }
    output[length++] = count;
    output[length++] = code;
    pos += count;
  }
  return output.subarray(0, length);
}

export function decodeRuns(payload: Buffer, needed: number): Buffer {
  safeInt(needed, 1, LIMITS.body, "expanded length");
  if (payload.length === 0 || payload.length % 2 !== 0 || payload.length > 2 * needed) {
    throw new RangeError("invalid packed length");
  }
  let written = 0;
  for (let at = 0; at < payload.length; at += 2) {
    const count = payload[at];
    if (!count || count > needed - written) {
      throw new RangeError("packed run crosses declared output boundary");
    }
    written += count;
  }
  if (written !== needed) {
    throw new RangeError("incomplete packed body");
  }
  const output = Buffer.alloc(needed);
  let next = 0;
  for (let at = 0; at < payload.length; at += 2) {
    const count = payload[at];
    output.fill(payload[at + 1], next, next + count);
    next += count;
  }
  return output;
}

function encodePayload(row: Value, format: Edition) {
  const kind = codes.indexOf(row.kind) + 1;
  safeInt(kind, 1, codes.length, "record category");
  const encoded = JSON.stringify(row.data);
  if (encoded === undefined) {
    throw new RangeError("JSON payload is missing");
  }
  const raw = Buffer.from(encoded);
  safeInt(raw.length, 1, LIMITS.body, "payload length");
  return { kind, raw, stored: format === 2 ? encodeRuns(raw) : raw };
}

export function writeTape(parcel: number, format: Edition, records: Value[]) {
  safeInt(parcel, 1, 0xffffffff, "parcel");
  edition(format);
  safeInt(records.length, 0, LIMITS.blocks, "record count");
  const rows = records.map(record => {
    if (format === 1 && record.kind === "decision") {
      throw new RangeError("edition one cannot carry decisions");
    }
    return encodePayload(record, format);
  });
  const begin = HEADER + rows.length * BLOCK;
  const expanded = rows.reduce((sum, item) => sum + item.raw.length, 0);
  const size = begin + rows.reduce((sum, item) => sum + item.stored.length, 0);
  if (size > LIMITS.file || expanded > LIMITS.totalOutput) {
    throw new RangeError("parcel exceeds capacity");
  }
  const tape = Buffer.alloc(size);
  tape.write(MAGIC, 0, "ascii");
  tape.writeUInt8(format, 4);
  tape.writeUInt32BE(parcel, 8);
  tape.writeUInt32BE(rows.length, 12);
  tape.writeUInt32BE(begin, 16);
  tape.writeUInt32BE(expanded, 20);
  let offset = begin;
  for (const [i, row] of rows.entries()) {
    const at = HEADER + BLOCK * i;
    tape.writeUInt16BE(i + 1, at);
    tape.writeUInt8(row.kind, at + 2);
    tape.writeUInt32BE(offset, at + 4);
    tape.writeUInt32BE(row.stored.length, at + 8);
    tape.writeUInt32BE(row.raw.length, at + 12);
    sha(row.stored).copy(tape, at + 16, 0, 4);
    row.stored.copy(tape, offset);
    offset += row.stored.length;
  }
  return tape;
}

function header(tape: Buffer) {
  if (tape.length < HEADER || tape.length > LIMITS.file || tape.toString("ascii", 0, 4) !== MAGIC) {
    throw new RangeError("unreadable scoring tape");
  }
  const format = edition(tape.readUInt8(4));
  if (tape.readUInt8(5) || tape.readUInt16BE(6)) {
    throw new RangeError("unrecognized tape attributes");
  }
  const parcel = safeInt(tape.readUInt32BE(8), 1, 0xffffffff, "parcel");
  const count = safeInt(tape.readUInt32BE(12), 0, LIMITS.blocks, "directory count");
  const begin = tape.readUInt32BE(16);
  const budget = safeInt(tape.readUInt32BE(20), 0, LIMITS.totalOutput, "expansion budget");
  if (begin !== HEADER + count * BLOCK || begin > tape.length) {
    throw new RangeError("invalid scoring tape directory");
  }
  return { format, parcel, count, begin, budget };
}

type Locator = { row: number; number: number; kind: number; begin: number; end: number; rawSize: number; hash: number };

function locate(tape: Buffer, offset: number, content: number): Locator | null {
  const begin = tape.readUInt32BE(offset + 4);
  const size = tape.readUInt32BE(offset + 8);
  const rawSize = tape.readUInt32BE(offset + 12);
  if (tape.readUInt8(offset + 3) || begin < content || begin >= tape.length || size === 0
      || size > tape.length - begin || rawSize === 0 || rawSize > LIMITS.body) {
    return null;
  }
  return {
    row: offset,
    number: tape.readUInt16BE(offset), kind: tape.readUInt8(offset + 2),
    begin, end: begin + size, rawSize, hash: tape.readUInt32BE(offset + 16),
  };
}

function listOverlap(values: Locator[]) {
  const excluded = new Set<number>();
  const opened = values.toSorted((a, b) => a.begin - b.begin || a.end - b.end);
  let top: Locator | undefined;
  for (const row of opened) {
    if (top && row.begin < top.end) {
      excluded.add(top.row);
      excluded.add(row.row);
    }
    if (!top || row.end > top.end) {
      top = row;
    }
  }
  return excluded;
}

export function readTape(tape: Buffer): Tape {
  const head = header(tape);
  const result: Tape = { parcel: head.parcel, edition: head.format, sha: sha(tape).toString("hex"), values: [], problems: [] };
  const valid: Locator[] = [];
  const counts = new Map<number, number>();
  for (let i = 0; i < head.count; i++) {
    const row = HEADER + BLOCK * i;
    const number = tape.readUInt16BE(row);
    counts.set(number, (counts.get(number) ?? 0) + 1);
    const entry = locate(tape, row, head.begin);
    if (!entry) {
      result.problems.push({ number, start: tape.readUInt32BE(row + 4), failure: "bounds" });
    } else {
      valid.push(entry);
    }
  }
  const overlapping = listOverlap(valid);
  let expanded = 0;
  for (const row of valid) {
    const failed = (failure: Failure) => result.problems.push({ number: row.number, start: row.begin, failure });
    const kind = codes[row.kind - 1];
    if (row.number === 0 || counts.get(row.number) !== 1) {
      failed("number");
    } else if (overlapping.has(row.row)) {
      failed("overlap");
    } else if (!kind || (head.format === 1 && kind === "decision")) {
      failed("type");
    } else {
      const stored = tape.subarray(row.begin, row.end);
      const original = sha(stored);
      if (original.readUInt32BE(0) !== row.hash) {
        failed("hash");
        continue;
      }
      let decoded: Buffer;
      try {
        if (head.format === 1 && stored.length !== row.rawSize) {
          throw new RangeError("raw length");
        }
        if (row.rawSize > head.budget - expanded) {
          throw new RangeError("declared aggregate length exceeded");
        }
        decoded = head.format === 2 ? decodeRuns(stored, row.rawSize) : stored;
        expanded += row.rawSize;
      } catch (error) {
        if (!(error instanceof RangeError)) {
          throw error;
        }
        failed("codec");
        continue;
      }
      try {
        result.values.push({ kind, data: JSON.parse(utf8.decode(decoded)),
          ref: { parcel: head.parcel, number: row.number, start: row.begin, end: row.end, sha: original.toString("hex") },
        });
      } catch (error) {
        if (!(error instanceof SyntaxError) && !(error instanceof TypeError)) {
          throw error;
        }
        failed("text");
      }
    }
  }
  result.values.sort((a, b) => a.ref.number - b.ref.number);
  result.problems.sort((a, b) => a.number - b.number || a.start - b.start);
  return result;
}
