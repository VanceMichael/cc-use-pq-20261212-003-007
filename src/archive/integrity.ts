import type { Book, Round } from "../event/material.js";
import { roundStandings } from "../event/standings.js";
import { parseReceipt } from "./receipt.js";

export function locateReceiptEvidence(book: Book, saved: unknown) {
  const receipt = parseReceipt(saved);
  const expected = new Map(receipt.sources.map(row => [row.parcel, row.sha]));
  const copies = new Map(Array.from(book.accepted.entries()).map(([parcel, tape]) =>
    [parcel, new Map(tape.values.map(row => [row.ref.number, row]))]));
  const ranks = [];
  for (const found of receipt.places) {
    const examined = found.evidence.map(source => {
      const parcel = book.accepted.get(source.parcel);
      const reference = copies.get(source.parcel)?.get(source.number);
      let state: "absent-parcel" | "lost-record" | "changed-original" | "changed-range" | "confirmed";
      if (!parcel) {
        state = "absent-parcel";
      } else if (!reference) {
        state = "lost-record";
      } else if (reference.ref.sha !== source.sha || reference.ref.start !== source.start
          || reference.ref.end !== source.end) {
        state = "changed-range";
      } else if (parcel.sha !== expected.get(source.parcel)) {
        state = "changed-original";
      } else {
        state = "confirmed";
      }
      return { ref: source, state, kind: reference?.kind ?? null };
    });
    ranks.push({ person: found.name, matched: examined.filter(entry => entry.state === "confirmed").length, examined });
  }
  return { division: receipt.division, receipt: receipt.verification, ranks };
}

export function traceRoundSources(book: Book, division: string, round: Round, person: string) {
  const place = roundStandings(book, division, round).find(row => row.name === person);
  if (!place) {
    return { found: false as const, reason: "unlisted-competitor" };
  }
  const summary = new Map<number, { numbers: Set<number>; kinds: Set<string> }>();
  const known = new Map(book.entries.map(row => [row.ref.parcel + ":" + row.ref.number, row.value.kind]));
  for (const source of place.used) {
    let packet = summary.get(source.parcel);
    if (!packet) {
      packet = { numbers: new Set<number>(), kinds: new Set<string>() };
      summary.set(source.parcel, packet);
    }
    packet.numbers.add(source.number);
    const kind = known.get(source.parcel + ":" + source.number);
    if (kind) {
      packet.kinds.add(kind);
    }
  }
  const sources = Array.from(summary.entries()).sort(([a], [b]) => a - b).map(([parcel, vals]) => ({
    parcel, numbers: Array.from(vals.numbers).sort((a, b) => a - b), kinds: Array.from(vals.kinds).sort(),
  }));
  return { found: true as const, round, person, state: place.state, score: place.score, sources };
}
