import { collectPackets, type Book } from "../event/material.js";
import { finalStandings, roundStandings } from "../event/standings.js";
import { readTape, writeTape, LIMITS, type Tape } from "../tape/codec.js";
import { parseReceipt, reopen } from "./receipt.js";

export type PacketOption = { parcel: number; raw: Buffer };
export type Transfer =
  | { ready: true; bytes: number; parcels: PacketOption[] }
  | { ready: false; reason: "receipt-not-verified" | "missing-archive" | "limit" | "cannot-replay" };

export function collectForDelivery(archive: Book, buffers: readonly Buffer[], input: unknown, maxBytes: number): Transfer {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || buffers.length > LIMITS.files
      || buffers.reduce((total, raw) => total + raw.length, 0) > LIMITS.input) {
    throw new RangeError("invalid archive transfer budget");
  }
  if (!reopen(archive, input).verified) {
    return { ready: false, reason: "receipt-not-verified" };
  }
  const desired = new Map(parseReceipt(input).sources.map(row => [row.parcel, row.sha]));
  const chosen = new Map<number, Buffer>();
  for (const raw of buffers) {
    let item: Tape;
    try {
      item = readTape(raw);
    } catch (error) {
      if (!(error instanceof RangeError)) {
        throw error;
      }
      continue;
    }
    if (desired.get(item.parcel) === item.sha) {
      chosen.set(item.parcel, raw);
    }
  }
  if (chosen.size !== desired.size) {
    return { ready: false, reason: "missing-archive" };
  }
  const parcels = Array.from(desired.keys()).map(parcel => ({ parcel, raw: chosen.get(parcel)! }));
  const bytes = parcels.reduce((size, row) => size + row.raw.length, 0);
  if (bytes > maxBytes) {
    return { ready: false, reason: "limit" };
  }
  if (!reopen(collectPackets(parcels.map(row => row.raw)), input).verified) {
    return { ready: false, reason: "cannot-replay" };
  }
  return { ready: true, bytes, parcels };
}

export type Conversion =
  | { converted: true; old: number; replacement: Buffer; releases: string[] }
  | { converted: false; failure: "missing-packet" | "degraded-material" | "edition-loss" | "different-results" };

function scores(book: Book, division: string) {
  const final = finalStandings(book, division);
  const project = (row: ReturnType<typeof roundStandings>[number]) => ({
    name: row.name, panel: row.panel, state: row.state, score: row.score, marks: row.marks,
    judges: row.judges.map(item => ({ judge: item.judge, state: item.state, issues: item.issues, marks: item.marks })),
  });
  return {
    places: final.places.map(place => ({ rank: place.rank, name: place.name, short: place.short, free: place.free })),
    short: final.preliminary.short.map(project),
    free: final.preliminary.free.map(project),
    held: final.held,
  };
}

export function convertEdition(inputs: readonly Buffer[], parcel: number, edition: 1 | 2): Conversion {
  const archive = collectPackets(inputs);
  const tape = archive.accepted.get(parcel);
  if (!tape) {
    return { converted: false, failure: "missing-packet" };
  }
  if (tape.problems.length || archive.notes.some(row => row.parcel === parcel)) {
    return { converted: false, failure: "degraded-material" };
  }
  if (edition === 1 && tape.values.some(row => row.kind === "decision")) {
    return { converted: false, failure: "edition-loss" };
  }
  const replacement = writeTape(parcel, edition, tape.values.map(row => ({ kind: row.kind, data: row.data })));
  const rewritten = inputs.map(bytes => {
    try {
      return readTape(bytes).parcel === parcel ? replacement : bytes;
    } catch (error) {
      if (!(error instanceof RangeError)) {
        throw error;
      }
      return bytes;
    }
  });
  const result = collectPackets(rewritten);
  const divisions = Array.from(new Set(archive.entries.map(e => e.value.division))).sort();
  if (divisions.some(division => JSON.stringify(scores(result, division)) !== JSON.stringify(scores(archive, division)))) {
    return { converted: false, failure: "different-results" };
  }
  return { converted: true, old: tape.edition, replacement, releases: divisions };
}
