import { LIMITS, readTape, type Kind, type Original, type Tape } from "../tape/codec.js";

import { parseState, type State } from "./register.js";
export { label, natural, record, parseState, parseRound } from "./register.js";
export type { Round, Entry, Panel, Card, Objection, Decision, State } from "./register.js";

export type Seen = { value: State; ref: Original };
export interface Book {
  accepted: Map<number, Tape>;
  copies: Map<number, number>;
  entries: Seen[];
  notes: { index: number; parcel?: number; detail: string }[];
}

export function collectPackets(inputs: readonly Buffer[]): Book {
  if (inputs.length > LIMITS.files || inputs.reduce((n, item) => n + item.length, 0) > LIMITS.input) {
    throw new RangeError("score archive input limit exceeded");
  }
  const queued = new Map<number, Array<{ index: number; tape: Tape }>>();
  const book: Book = { accepted: new Map(), copies: new Map(), entries: [], notes: [] };
  for (const [index, input] of inputs.entries()) {
    try {
      const tape = readTape(input);
      const copies = queued.get(tape.parcel) ?? [];
      copies.push({ index, tape });
      queued.set(tape.parcel, copies);
    } catch (error) {
      if (!(error instanceof RangeError)) {
        throw error;
      }
      book.notes.push({ index, detail: error.message });
    }
  }
  for (const number of Array.from(queued.keys()).sort((a, b) => a - b)) {
    const group = queued.get(number)!;
    const first = group[0].tape;
    if (group.some(item => item.tape.sha !== first.sha)) {
      for (const item of group) {
        book.notes.push({ index: item.index, parcel: number, detail: "competing packet original" });
      }
      continue;
    }
    book.accepted.set(number, first);
    book.copies.set(number, group.length - 1);
    for (const entry of first.values) {
      try {
        book.entries.push({ value: parseState(entry.kind, entry.data), ref: entry.ref });
      } catch (error) {
        if (!(error instanceof TypeError) && !(error instanceof RangeError)) {
          throw error;
        }
        book.notes.push({ index: group[0].index, parcel: number, detail: error.message });
      }
    }
    if (book.entries.length > 30_000) {
      throw new RangeError("excess score records");
    }
  }
  book.notes.sort((a, b) => a.index - b.index);
  return book;
}

export type Item<K extends Kind> = { value: Extract<State, { kind: K }>; ref: Original };

export function items<K extends Kind>(book: Book, kind: K, division: string): Item<K>[] {
  return book.entries.filter((row): row is Item<K> => row.value.kind === kind && row.value.division === division);
}
