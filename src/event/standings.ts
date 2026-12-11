import { label, items, type Book, type Round } from "./material.js";
import { chooseEntrants, choosePanels } from "./rules.js";
import { judgeCard, roundInputs, type JudgeResult } from "./judging.js";
import type { Original } from "../tape/codec.js";

export type RoundState = "scored" | "missing-panel" | "contested-panel" | "conflicted-entry"
  | "judge-cards" | "conflicting-program" | "incompatible-score-shape";

export interface Performance {
  name: string;
  round: Round;
  state: RoundState;
  panel: number | null;
  score: number | null;
  judges: JudgeResult[];
  used: Original[];
  marks: number[];
}

function middle(marks: number[]) {
  const ordered = marks.toSorted((a, b) => a - b);
  const retained = ordered.slice(1, -1);
  return Math.floor(retained.reduce((sum, mark) => sum + mark, 0) / retained.length);
}

export function roundStandings(book: Book, division: string, round: Round): Performance[] {
  label(division, "division");
  const panel = choosePanels(items(book, "panel", division), round);
  const authorities = chooseEntrants(book, division);
  const inputs = panel.state === "accepted" ? roundInputs(book, division, round, panel.selected.revision) : null;
  return authorities.map(({ name, result }) => {
    const output: Performance = { name, round, panel: null, score: null, judges: [], used: result.sources, state: "scored", marks: [] };
    if (result.state !== "accepted") {
      output.state = "conflicted-entry";
      return output;
    }
    output.used = [...output.used, ...panel.sources];
    if (panel.state !== "accepted") {
      output.state = panel.state === "missing" ? "missing-panel" : "contested-panel";
      return output;
    }
    const authorized = panel.selected;
    output.panel = authorized.revision;
    output.judges = authorized.judges.map(person => judgeCard(inputs!, name, person, authorized.programs));
    output.used.push(...output.judges.flatMap(item => item.sources));
    if (output.judges.some(item => item.state !== "accepted")) {
      output.state = "judge-cards";
      return output;
    }
    const standard = output.judges[0];
    if (output.judges.some(item => item.program !== standard.program)) {
      output.state = "conflicting-program";
      return output;
    }
    if (output.judges.some(item => item.marks?.length !== standard.marks?.length)) {
      output.state = "incompatible-score-shape";
      return output;
    }
    output.marks = standard.marks!.map((_, index) => middle(output.judges.map(item => item.marks![index])));
    output.score = output.marks.reduce((sum, value) => sum + value, 0);
    return output;
  });
}

export interface Place {
  rank: number;
  name: string;
  total: number;
  short: number;
  free: number;
  evidence: Original[];
}

export interface Standings {
  division: string;
  places: Place[];
  held: { name: string; short: RoundState; free: RoundState }[];
  preliminary: Record<Round, Performance[]>;
}

export function finalStandings(book: Book, division: string): Standings {
  const short = roundStandings(book, division, "short");
  const free = roundStandings(book, division, "free");
  const places: Place[] = [];
  const held: Standings["held"] = [];
  const byName = new Map(free.map(item => [item.name, item]));
  for (const early of short) {
    const late = byName.get(early.name)!;
    if (early.state !== "scored" || late.state !== "scored") {
      held.push({ name: early.name, short: early.state, free: late.state });
    } else {
      places.push({
        rank: 0, name: early.name, total: early.score! + late.score!, short: early.score!, free: late.score!,
        evidence: [...early.used, ...late.used],
      });
    }
  }
  places.sort((a, b) => b.total - a.total || b.free - a.free || a.name.localeCompare(b.name, "en"));
  for (const [i, place] of places.entries()) {
    const prior = places[i - 1];
    place.rank = prior && prior.total === place.total && prior.free === place.free ? prior.rank : i + 1;
  }
  return { division, places, held, preliminary: { short, free } };
}
