import type { Original } from "../tape/codec.js";
import { items, type Book, type Item, type Panel } from "./material.js";
import { equivalent } from "./rules.js";

export type CardState = "accepted" | "missing-card" | "conflicting-card" | "conflicting-objection"
  | "missing-decision" | "conflicting-decision" | "different-program" | "different-mark-count";

export interface JudgeResult {
  judge: string;
  state: CardState;
  marks: number[] | null;
  sources: Original[];
  issues: string[];
  program: string | null;
}

type Draw = ReturnType<typeof roundInputs>;

export function roundInputs(book: Book, division: string, round: Panel["round"], version: number) {
  const cards = new Map<string, Item<"card">[]>();
  const objections = new Map<string, Item<"objection">[]>();
  const decisions = new Map<string, Item<"decision">[]>();
  const key = (row: { competitor: string; judge: string }) => row.competitor + "/" + row.judge;
  for (const entry of items(book, "card", division)) {
    if (entry.value.round === round && entry.value.panel === version) {
      const k = key(entry.value);
      const list = cards.get(k) ?? [];
      list.push(entry);
      cards.set(k, list);
    }
  }
  for (const entry of items(book, "objection", division)) {
    if (entry.value.round === round && entry.value.panel === version) {
      const k = key(entry.value);
      const list = objections.get(k) ?? [];
      list.push(entry);
      objections.set(k, list);
    }
  }
  for (const entry of items(book, "decision", division)) {
    if (entry.value.round === round && entry.value.panel === version) {
      const k = key(entry.value);
      const list = decisions.get(k) ?? [];
      list.push(entry);
      decisions.set(k, list);
    }
  }
  return { cards, objections, decisions };
}

export function judgeCard(inputs: Draw, name: string, judge: string, programs: readonly string[]): JudgeResult {
  const key = name + "/" + judge;
  const candidates = inputs.cards.get(key) ?? [];
  const newest = candidates.reduce((n, item) => Math.max(n, item.value.serial), 0);
  const found = equivalent(candidates.filter(item => item.value.serial === newest));
  const answer: JudgeResult = { judge, state: "accepted", marks: null, sources: found.sources, issues: [], program: null };
  if (found.state !== "accepted") {
    answer.state = found.state === "missing" ? "missing-card" : "conflicting-card";
    return answer;
  }
  if (!programs.includes(found.selected.program)) {
    answer.state = "different-program";
    return answer;
  }
  answer.program = found.selected.program;
  const active = (inputs.objections.get(key) ?? []).filter(item => item.value.serial === newest);
  const request = equivalent(active);
  if (request.state === "contested") {
    answer.state = "conflicting-objection";
    answer.sources.push(...request.sources);
    return answer;
  }
  if (request.state === "missing") {
    answer.marks = found.selected.marks;
    return answer;
  }
  answer.issues.push(request.selected.id);
  const choices = equivalent((inputs.decisions.get(key) ?? []).filter(item => item.value.serial === newest
    && item.value.objection === request.selected.id));
  answer.sources.push(...request.sources, ...choices.sources);
  if (choices.state !== "accepted") {
    answer.state = choices.state === "missing" ? "missing-decision" : "conflicting-decision";
    return answer;
  }
  const changed = choices.selected.verdict === "replace" ? choices.selected.points : found.selected.marks;
  if (changed.length !== found.selected.marks.length) {
    answer.state = "different-mark-count";
    return answer;
  }
  answer.marks = changed;
  return answer;
}
