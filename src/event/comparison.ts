import type { Book, Round } from "./material.js";
import { roundStandings } from "./standings.js";

export function compareJudges(book: Book, division: string, round: Round, first: string, second: string) {
  if (first === second) {
    throw new RangeError("two different judges are needed");
  }
  const matches = [];
  const incomplete = [];
  for (const report of roundStandings(book, division, round)) {
    const a = report.judges.find(row => row.judge === first);
    const b = report.judges.find(row => row.judge === second);
    if (!a || !b || a.state !== "accepted" || b.state !== "accepted" || !a.marks || !b.marks
        || !a.program || a.program !== b.program || a.marks.length !== b.marks.length) {
      incomplete.push(report.name);
      continue;
    }
    const differences = a.marks.map((value, i) => b.marks![i] - value);
    matches.push({
      name: report.name,
      program: a.program,
      panel: report.panel,
      differences,
      maxDifference: differences.reduce((max, item) => Math.max(max, Math.abs(item)), 0),
      firstSource: a.sources,
      secondSource: b.sources,
    });
  }
  return { division, round, first, second, matches, incomplete };
}

export function divisionReadiness(book: Book, division: string) {
  const rounds = ["short", "free"] as const;
  const pending = [];
  for (const round of rounds) {
    const scores = roundStandings(book, division, round);
    const counts = new Map<string, number>();
    for (const score of scores) {
      counts.set(score.state, (counts.get(score.state) ?? 0) + 1);
    }
    pending.push({ round, entrants: scores.length, byState: Object.fromEntries(counts),
      incomplete: scores.filter(row => row.state !== "scored").map(row => row.name) });
  }
  return { division, pending };
}
