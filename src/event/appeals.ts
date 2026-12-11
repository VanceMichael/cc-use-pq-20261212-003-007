import { items, type Book, type Round } from "./material.js";
import { roundStandings } from "./standings.js";

export function appealRegister(book: Book, division: string, round: Round, name: string) {
  const short = roundStandings(book, division, round);
  const current = short.find(entry => entry.name === name);
  const appeals = items(book, "objection", division)
    .filter(row => row.value.competitor === name && row.value.round === round);
  const entries = items(book, "decision", division)
    .filter(row => row.value.competitor === name && row.value.round === round);
  const rendered = appeals.map(row => {
    const x = row.value;
    const judge = current?.judges.find(j => j.judge === x.judge);
    const decisions = entries.filter(item => {
      const match = item.value;
      return match.panel === x.panel && match.judge === x.judge && match.objection === x.id && match.serial === x.serial;
    });
    return {
      id: x.id, judge: x.judge, serial: x.serial, panel: x.panel,
      request: row.ref,
      applies: Boolean(current && current.panel === x.panel && judge?.issues.includes(x.id)),
      decisions,
    };
  });
  return { name, round, rankable: current?.state === "scored", requests: rendered };
}

export function unresolvedCards(book: Book, division: string, maxRecords: number) {
  if (!Number.isSafeInteger(maxRecords) || maxRecords < 1 || maxRecords > 30_000) {
    throw new RangeError("invalid note record budget");
  }
  const rows = [];
  for (const round of ["short", "free"] as const) {
    for (const performance of roundStandings(book, division, round)) {
      if (performance.state === "scored") {
        continue;
      }
      for (const judge of performance.judges) {
        if (judge.state !== "accepted") {
          rows.push({ round, competitor: performance.name, judge: judge.judge, state: judge.state });
        }
      }
    }
  }
  return { count: rows.length, partial: rows.length > maxRecords, rows: rows.slice(0, maxRecords) };
}
