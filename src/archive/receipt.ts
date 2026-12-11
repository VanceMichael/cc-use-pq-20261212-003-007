import { createHash } from "node:crypto";
import type { Book } from "../event/material.js";
import { label, natural, record } from "../event/material.js";
import { finalStandings } from "../event/standings.js";
import type { Original } from "../tape/codec.js";

interface Place {
  name: string;
  rank: number;
  score: number;
  evidence: Original[];
}
export interface Body {
  format: "panel-standing/1";
  division: string;
  sources: { parcel: number; sha: string }[];
  places: Place[];
}
export interface Receipt extends Body {
  verification: string;
}

function hex(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) {
    throw new RangeError("invalid archive digest");
  }
  return value;
}

function canonicalize(data: unknown): string {
  if (Array.isArray(data)) {
    return "[" + data.map(canonicalize).join(",") + "]";
  }
  if (data && typeof data === "object") {
    const row = data as Record<string, unknown>;
    return "{" + Object.keys(row).sort().map(k => JSON.stringify(k) + ":" + canonicalize(row[k])).join(",") + "}";
  }
  const value = JSON.stringify(data);
  if (value === undefined) {
    throw new RangeError("invalid receipt value");
  }
  return value;
}

const checksum = (body: Body) => createHash("sha256").update(canonicalize(body)).digest("hex");
const key = (row: Original) => row.parcel + ":" + row.number;
const byRef = (a: Original, b: Original) => a.parcel - b.parcel || a.number - b.number;

function uniqueEvidence(refs: Original[]): Original[] {
  const unique = new Map(refs.map(row => [key(row), row]));
  return Array.from(unique.values()).sort(byRef);
}

function sourcePackets(book: Book, division: string) {
  const ids = new Set(book.entries.filter(row => row.value.division === division).map(row => row.ref.parcel));
  return Array.from(ids).sort((a, b) => a - b).map(parcel => ({ parcel, sha: book.accepted.get(parcel)!.sha }));
}

export function issue(book: Book, division: string): Receipt {
  const computed = finalStandings(book, division);
  if (computed.places.length === 0 || computed.held.length) {
    throw new RangeError("division results are not ready to archive");
  }
  const body: Body = {
    format: "panel-standing/1", division, sources: sourcePackets(book, division),
    places: computed.places.map(item => ({
      name: item.name, rank: item.rank, score: item.total, evidence: uniqueEvidence(item.evidence),
    })),
  };
  const output = { ...body, verification: checksum(body) };
  if (Buffer.byteLength(JSON.stringify(output)) > 8 * 1024 * 1024) {
    throw new RangeError("receipt exceeds its size limit");
  }
  return parseReceipt(output);
}

function readSources(raw: unknown) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 32) {
    throw new RangeError("invalid packets listed in receipt");
  }
  let previous = 0;
  return raw.map(value => {
    const row = record(value, ["parcel", "sha"]);
    const parcel = natural(row.parcel, "parcel", previous + 1, 0xffffffff);
    previous = parcel;
    return { parcel, sha: hex(row.sha) };
  });
}

function readPlace(input: unknown, sources: Set<number>): Place {
  const row = record(input, ["name", "rank", "score", "evidence"]);
  if (!Array.isArray(row.evidence) || !row.evidence.length || row.evidence.length > 2048) {
    throw new RangeError("invalid scoring evidence");
  }
  const evidence: Original[] = [];
  for (const value of row.evidence) {
    const ref = record(value, ["parcel", "number", "start", "end", "sha"]);
    const parcel = natural(ref.parcel, "parcel", 1, 0xffffffff);
    const number = natural(ref.number, "directory number", 1, 0xffff);
    const start = natural(ref.start, "start", 0, 8 * 1024 * 1024);
    const end = natural(ref.end, "end", start + 1, 8 * 1024 * 1024);
    if (!sources.has(parcel)) {
      throw new Error("receipt references an unregistered tape");
    }
    const source = { parcel, number, start, end, sha: hex(ref.sha) };
    const previous = evidence.at(-1);
    if (previous && byRef(previous, source) >= 0) {
      throw new Error("score references are not distinct and sorted");
    }
    evidence.push(source);
  }
  return {
    name: label(row.name, "name"), rank: natural(row.rank, "rank", 1, 30_000),
    score: natural(row.score, "score", 0, 2_000_000), evidence,
  };
}

export function parseReceipt(value: unknown): Receipt {
  const row = record(value, ["format", "division", "sources", "places", "verification"]);
  if (row.format !== "panel-standing/1" || !Array.isArray(row.places) || !row.places.length || row.places.length > 1200) {
    throw new Error("bad standing format");
  }
  const sources = readSources(row.sources);
  const parcels = new Set(sources.map(row => row.parcel));
  const places = row.places.map(place => readPlace(place, parcels));
  if (new Set(places.map(place => place.name)).size !== places.length) {
    throw new Error("receipt lists duplicate competitors");
  }
  const body: Body = { format: row.format, division: label(row.division, "division"), sources, places };
  const verification = hex(row.verification);
  if (checksum(body) !== verification) {
    throw new Error("receipt integrity check failed");
  }
  return { ...body, verification };
}

export function reopen(book: Book, raw: unknown) {
  let receipt: Receipt;
  try {
    receipt = parseReceipt(raw);
  } catch (error) {
    if (!(error instanceof TypeError) && !(error instanceof RangeError) && !(error instanceof Error)) {
      throw error;
    }
    return { verified: false as const, reason: "malformed-receipt" };
  }
  if (canonicalize(sourcePackets(book, receipt.division)) !== canonicalize(receipt.sources)) {
    return { verified: false as const, reason: "packet-sha-changed" };
  }
  const current = finalStandings(book, receipt.division);
  if (current.held.length > 0) {
    return { verified: false as const, reason: "standing-no-longer-final" };
  }
  const newPlaces = current.places.map(row => ({ name: row.name, rank: row.rank, score: row.total,
    evidence: uniqueEvidence(row.evidence) }));
  return canonicalize(newPlaces) === canonicalize(receipt.places)
    ? { verified: true as const } : { verified: false as const, reason: "standing-changed" };
}
