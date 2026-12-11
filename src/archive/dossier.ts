import { items, label, type Book, type Round } from "../event/material.js";
import { chooseEntrants } from "../event/rules.js";
import { finalStandings } from "../event/standings.js";
import { panelHistory } from "../event/panel-history.js";
import type { Original } from "../tape/codec.js";

interface Flag {
  round: Round;
  competitor: string;
  reason: string;
  sources: Original[];
}

function byOrigin(a: Original, b: Original) {
  return a.parcel - b.parcel || a.number - b.number;
}

function collectSources(refs: Original[]) {
  return Array.from(new Map(refs.map(ref => [ref.parcel + "/" + ref.number, ref])).values()).sort(byOrigin);
}

export function divisionDossier(book: Book, division: string) {
  label(division, "division");
  const rounds = ["short", "free"] as const;
  const standings = finalStandings(book, division);
  const entrants = chooseEntrants(book, division);
  const files = new Map<number, {
    parcel: number;
    edition: number;
    sha: string;
    contestants: Set<string>;
    records: Set<number>;
    includesPanel: boolean;
    unreadable: { number: number; failure: string }[];
  }>();
  for (const { value, ref } of book.entries) {
    if (value.division !== division) {
      continue;
    }
    const tape = book.accepted.get(ref.parcel)!;
    let file = files.get(ref.parcel);
    if (!file) {
      file = {
        parcel: ref.parcel, edition: tape.edition, sha: tape.sha,
        contestants: new Set(), records: new Set(), includesPanel: false,
        unreadable: tape.problems.map(row => ({ number: row.number, failure: row.failure })),
      };
      files.set(ref.parcel, file);
    }
    file.records.add(ref.number);
    if (value.kind === "panel") {
      file.includesPanel = true;
    } else {
      file.contestants.add(value.competitor);
    }
  }

  const holds: Flag[] = [];
  for (const round of rounds) {
    for (const performance of standings.preliminary[round]) {
      if (performance.state === "scored") {
        continue;
      }
      holds.push({
        round,
        competitor: performance.name,
        reason: performance.state,
        sources: collectSources(performance.used),
      });
    }
  }

  const registered = new Set(entrants.map(row => row.name));
  const loose = items(book, "card", division).filter(row => !registered.has(row.value.competitor));
  const orphans = new Map<string, { competitor: string; short: Original[]; free: Original[] }>();
  for (const { value, ref } of loose) {
    let card = orphans.get(value.competitor);
    if (!card) {
      card = { competitor: value.competitor, short: [], free: [] };
      orphans.set(value.competitor, card);
    }
    card[value.round].push(ref);
  }

  const origins = Array.from(files.values()).sort((a, b) => a.parcel - b.parcel).map(row => ({
    ...row,
    contestants: Array.from(row.contestants).sort(),
    records: Array.from(row.records).sort((a, b) => a - b),
  }));
  const affectedNotes = book.notes.filter(note => note.parcel !== undefined && files.has(note.parcel));
  const unattachedNotes = book.notes.filter(note => note.parcel === undefined);
  return {
    division,
    ready: standings.places.length > 0 && holds.length === 0,
    origins,
    completed: standings.places.map(row => ({ name: row.name, rank: row.rank, score: row.total })),
    holds,
    registration: entrants.map(row => ({
      name: row.name,
      state: row.result.state,
      sources: collectSources(row.result.sources),
    })),
    panels: rounds.map(round => ({
      round,
      history: panelHistory(book, division, round),
    })),
    orphanCards: Array.from(orphans.values()).sort((a, b) => a.competitor.localeCompare(b.competitor, "en"))
      .map(row => ({ ...row, short: collectSources(row.short), free: collectSources(row.free) })),
    parcelDiagnostics: affectedNotes,
    unidentifiedIntake: unattachedNotes,
  };
}
