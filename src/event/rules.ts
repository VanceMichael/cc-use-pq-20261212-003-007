import { type Item, type Book, items, type Round } from "./material.js";
import type { Original } from "../tape/codec.js";

export type Resolved<T> =
  | { state: "missing"; sources: Original[] }
  | { state: "contested"; sources: Original[] }
  | { state: "accepted"; selected: T; sources: Original[] };

export function equivalent<T>(selected: { value: T; ref: Original }[]): Resolved<T> {
  if (!selected.length) {
    return { state: "missing", sources: [] };
  }
  const first = selected[0].value;
  const sources = selected.map(row => row.ref);
  if (selected.some(row => JSON.stringify(row.value) !== JSON.stringify(first))) {
    return { state: "contested", sources };
  }
  return { state: "accepted", selected: first, sources };
}

export function choosePanels(inputs: Item<"panel">[], round: Round) {
  const candidates = inputs.filter(item => item.value.round === round);
  const newest = candidates.reduce((n, item) => Math.max(n, item.value.revision), 0);
  return equivalent(candidates.filter(item => item.value.revision === newest));
}

export function chooseEntrants(book: Book, division: string) {
  const table = new Map<string, Item<"entry">[]>();
  const numbers = new Map<string, Set<string>>();
  for (const entry of items(book, "entry", division)) {
    const seen = table.get(entry.value.competitor) ?? [];
    seen.push(entry);
    table.set(entry.value.competitor, seen);
    const registrations = numbers.get(entry.value.registration) ?? new Set<string>();
    registrations.add(entry.value.competitor);
    numbers.set(entry.value.registration, registrations);
  }
  return Array.from(table.entries()).sort(([a], [b]) => a.localeCompare(b, "en")).map(([name, claims]) => {
    const result = equivalent(claims);
    if (result.state === "accepted" && numbers.get(result.selected.registration)!.size > 1) {
      return { name, result: { state: "contested" as const, sources: result.sources } };
    }
    return { name, result };
  });
}
