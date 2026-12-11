import type { Book, Round } from "./material.js";
import { finalStandings, roundStandings } from "./standings.js";
import { type CardState } from "./judging.js";

export function reportedIssues(book: Book, division: string, round: Round) {
  const standings = roundStandings(book, division, round);
  const codes = new Map<CardState, number>();
  const rows = [];
  for (const detail of standings) {
    const complaints = detail.judges.filter(judge => judge.state !== "accepted");
    for (const judge of complaints) {
      codes.set(judge.state, (codes.get(judge.state) ?? 0) + 1);
    }
    if (detail.state !== "scored") {
      rows.push({
        name: detail.name, panel: detail.panel, round, state: detail.state,
        pending: complaints.map(card => ({ judge: card.judge, status: card.state, source: card.sources })),
      });
    }
  }
  return { division, round, status: Object.fromEntries(codes), candidates: rows };
}

export function diffStandings(before: Book, after: Book, division: string) {
  const a = finalStandings(before, division);
  const b = finalStandings(after, division);
  const x = new Map(a.places.map(place => [place.name, place]));
  const y = new Map(b.places.map(place => [place.name, place]));
  const heldBefore = new Map(a.held.map(row => [row.name, row]));
  const heldAfter = new Map(b.held.map(row => [row.name, row]));
  const competitors = new Set([...x.keys(), ...y.keys(), ...heldBefore.keys(), ...heldAfter.keys()]);
  const movements = [];
  for (const name of Array.from(competitors).sort()) {
    const prior = x.get(name);
    const current = y.get(name);
    const reasonBefore = heldBefore.get(name);
    const reasonAfter = heldAfter.get(name);
    if (prior?.rank === current?.rank && prior?.total === current?.total
        && reasonBefore?.free === reasonAfter?.free && reasonBefore?.short === reasonAfter?.short) {
      continue;
    }
    movements.push({
      name,
      rankBefore: prior?.rank ?? null, rankAfter: current?.rank ?? null,
      scoreBefore: prior?.total ?? null, scoreAfter: current?.total ?? null,
      heldBefore: reasonBefore ? [reasonBefore.short, reasonBefore.free] : [],
      heldAfter: reasonAfter ? [reasonAfter.short, reasonAfter.free] : [],
    });
  }
  const archives = new Set([...before.accepted.keys(), ...after.accepted.keys()]);
  const packetChanges = Array.from(archives).sort((a, b) => a - b).filter(id =>
    before.accepted.get(id)?.sha !== after.accepted.get(id)?.sha);
  return { division, movements, packetChanges };
}

export function inventory(book: Book) {
  return {
    packets: Array.from(book.accepted.values()).map(packet => ({
      id: packet.parcel, edition: packet.edition, sha: packet.sha,
      readable: packet.values.length, duplicate: book.copies.get(packet.parcel), unreadable: packet.problems,
    })),
    diagnostics: book.notes,
    divisions: Array.from(new Set(book.entries.map(row => row.value.division))).sort(),
  };
}
