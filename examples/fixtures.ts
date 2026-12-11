import { readTape, writeTape, type Value } from "../src/tape/codec.js";
import type { Round } from "../src/event/material.js";

export const DIVISION = "Youth";
export const PANEL = ["Chen", "Lu", "Sun"];
export const PROGRAM = "Classic";
export const STAGES = ["short", "free"] as const;

export function entry(name: string, division = DIVISION, registration = "R" + name): Value {
  return { kind: "entry", data: { division, competitor: name, registration } };
}

export function panel(round: Round, version = 1, judges = PANEL, programs = [PROGRAM], division = DIVISION): Value {
  return { kind: "panel", data: { division, round, panel: version, judges, programs } };
}

export function card(name: string, round: Round, judge: string, marks: number[], options: {
  serial?: number; program?: string; version?: number; division?: string;
} = {}): Value {
  return { kind: "card", data: { division: options.division ?? DIVISION, competitor: name, round, judge, marks,
    serial: options.serial ?? 1, panel: options.version ?? 1, program: options.program ?? PROGRAM } };
}

export function objection(name: string, round: Round, judge: string, id = "O1", serial = 1): Value {
  return { kind: "objection", data: { division: DIVISION, competitor: name, round, judge, serial, panel: 1, id } };
}

export function decision(name: string, round: Round, judge: string, points: number[], id = "O1", serial = 1): Value {
  return { kind: "decision", data: { division: DIVISION, competitor: name, round, judge, serial, panel: 1, objection: id,
    verdict: points.length ? "replace" : "uphold", points } };
}

export function collection() {
  const registration = writeTape(10, 1, [entry("Aster"), entry("Brook"), panel("short"), panel("free")]);
  const cards = (round: Round, pair: number) => ["Aster", "Brook"].flatMap((name, offset) => PANEL.map((judge, index) =>
    card(name, round, judge, [pair - offset * 13 + index * 2, 11 + index])));
  return {
    registration,
    short: writeTape(20, 1, cards("short", 70)),
    free: writeTape(30, 2, cards("free", 65)),
    irrelevant: writeTape(99, 1, [entry("Cedar", "Open")]),
  };
}

export function corruptRecord(tape: Buffer, number: number) {
  const original = readTape(tape).values.find(row => row.ref.number === number);
  if (!original) {
    throw new RangeError("fixture record absent");
  }
  const copy = Buffer.from(tape);
  copy[original.ref.start] ^= 0x20;
  return copy;
}
