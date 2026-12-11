import type { Original } from "../tape/codec.js";
import { items, type Book, type Round, type Panel } from "./material.js";
import { equivalent } from "./rules.js";
import { judgeCard, roundInputs, type JudgeResult } from "./judging.js";

export interface HistoricalPanel {
  division: string;
  round: Round;
  panel: number;
  officials: string[];
  state: "seen" | "contested";
  programs: string[];
  sources: Original[];
}

export function panelHistory(archive: Book, division: string, round: Round): HistoricalPanel[] {
  const panels = new Map<number, ReturnType<typeof items<"panel">>>();
  for (const row of items(archive, "panel", division)) {
    if (row.value.round !== round) {
      continue;
    }
    const copies = panels.get(row.value.revision) ?? [];
    copies.push(row);
    panels.set(row.value.revision, copies);
  }
  return Array.from(panels.entries()).sort(([a], [b]) => a - b).map(([panel, rows]) => {
    const decision = equivalent(rows);
    const available = decision.state === "accepted";
    return {
      division, round, panel,
      officials: available ? decision.selected.judges : [],
      state: available ? "seen" : "contested",
      programs: available ? decision.selected.programs : [],
      sources: decision.sources,
    };
  });
}

function checkPrior(archive: Book, current: HistoricalPanel, competitor: string) {
  if (current.state !== "seen") {
    return null;
  }
  const view = roundInputs(archive, current.division, current.round, current.panel);
  return current.officials.map(who => judgeCard(view, competitor, who, current.programs));
}

interface CardChange {
  judge: string;
  old: JudgeResult["state"] | "not-assigned";
  current: JudgeResult["state"] | "not-assigned";
  oldMarkCount: number | null;
  currentMarkCount: number | null;
  oldEvidence: Original[];
  currentEvidence: Original[];
}

function equalCards(a?: JudgeResult, b?: JudgeResult): boolean {
  return a?.state === b?.state && a?.program === b?.program && JSON.stringify(a?.marks) === JSON.stringify(b?.marks);
}

export function panelTransition(archive: Book, division: string, round: Round, competitor: string, a: number, b: number) {
  if (a >= b) {
    throw new RangeError("select an older and a newer panel revision");
  }
  const view = panelHistory(archive, division, round);
  const from = view.find(panel => panel.panel === a);
  const to = view.find(panel => panel.panel === b);
  const missing = [from, to].some(panel => !panel || panel.state !== "seen");
  if (missing) {
    return { valid: false as const, reason: "panel-unavailable", from: from ?? null, to: to ?? null };
  }
  const old = new Map(checkPrior(archive, from!, competitor)!.map(row => [row.judge, row]));
  const recent = new Map(checkPrior(archive, to!, competitor)!.map(row => [row.judge, row]));
  const names = Array.from(new Set([...old.keys(), ...recent.keys()])).sort();
  const changed: CardChange[] = [];
  for (const judge of names) {
    const previous = old.get(judge);
    const current = recent.get(judge);
    if (equalCards(previous, current)) {
      continue;
    }
    changed.push({
      judge, old: previous?.state ?? "not-assigned", current: current?.state ?? "not-assigned",
      oldMarkCount: previous?.marks?.length ?? null, currentMarkCount: current?.marks?.length ?? null,
      oldEvidence: previous?.sources ?? [], currentEvidence: current?.sources ?? [],
    });
  }
  return { valid: true as const, from, to, competitor, changed };
}

export function panelCoverage(panel: Panel, archive: Book) {
  const current = roundInputs(archive, panel.division, panel.round, panel.revision);
  const contestants = items(archive, "entry", panel.division).map(row => row.value.competitor);
  return panel.judges.map(judge => {
    const missing = Array.from(new Set(contestants)).filter(person => !current.cards.get(person + "/" + judge)).sort();
    return { judge, missing };
  });
}
