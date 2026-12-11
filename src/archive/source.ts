import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { collectPackets, natural, type Book } from "../event/material.js";
import { LIMITS, readTape } from "../tape/codec.js";
import { parseReceipt, reopen } from "./receipt.js";

export async function boundedFile(path: string, cap: number): Promise<Buffer> {
  const file = await open(path, "r");
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(cap)) {
      throw new RangeError("file outside intake limits");
    }
    const bytes = Buffer.alloc(Number(before.size));
    for (let at = 0; at < bytes.length;) {
      const { bytesRead } = await file.read(bytes, at, bytes.length - at, at);
      if (!bytesRead) {
        throw new RangeError("file ended during load");
      }
      at += bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
      throw new Error("file changed during load");
    }
    return bytes;
  } finally {
    await file.close();
  }
}

export async function loadPackets(paths: readonly string[]) {
  if (paths.length > LIMITS.files || paths.length === 0) {
    throw new RangeError("supply one through 32 packet paths");
  }
  const result: Buffer[] = [];
  let available: number = LIMITS.input;
  for (const path of paths) {
    const loaded = await boundedFile(path, Math.min(available, LIMITS.file));
    result.push(loaded);
    available -= loaded.length;
  }
  return result;
}

export async function readArchive(paths: string[]): Promise<Book> {
  return collectPackets(await loadPackets(paths));
}

export async function readReceiptFile(path: string): Promise<unknown> {
  const raw = await boundedFile(path, 8 * 1024 * 1024);
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
}

export function traceCard(book: Book, input: unknown, person: string, ordinal: number, raw: Buffer) {
  const receipt = parseReceipt(input);
  const place = receipt.places.find(row => row.name === person);
  if (!place) {
    throw new RangeError("competitor not listed");
  }
  const selected = place.evidence[natural(ordinal, "evidence index", 1, place.evidence.length) - 1];
  const parcel = receipt.sources.find(row => row.parcel === selected.parcel)!;
  const tape = readTape(raw);
  if (tape.parcel !== parcel.parcel || tape.sha !== parcel.sha) {
    throw new RangeError("receipt and supplied original differ");
  }
  const original = tape.values.find(value => value.ref.number === selected.number);
  if (!original || original.ref.sha !== selected.sha
      || original.ref.start !== selected.start || original.ref.end !== selected.end) {
    throw new RangeError("record is absent at receipted location");
  }
  return { person, place: place.rank, category: original.kind, range: original.ref,
    bytesHash: createHash("sha256").update(raw.subarray(original.ref.start, original.ref.end)).digest("hex"),
    currentVerification: reopen(book, receipt), data: original.data,
  };
}
