import type { Kind } from "../tape/codec.js";

export type Round = "short" | "free";

export interface Entry {
  kind: "entry";
  competitor: string;
  division: string;
  registration: string;
}
export interface Panel {
  kind: "panel";
  division: string;
  round: Round;
  revision: number;
  judges: string[];
  programs: string[];
}
export interface Card {
  kind: "card";
  competitor: string;
  division: string;
  round: Round;
  panel: number;
  judge: string;
  program: string;
  serial: number;
  marks: number[];
}
export interface Objection {
  kind: "objection";
  competitor: string;
  division: string;
  round: Round;
  panel: number;
  judge: string;
  serial: number;
  id: string;
}
export interface Decision {
  kind: "decision";
  competitor: string;
  division: string;
  round: Round;
  panel: number;
  objection: string;
  verdict: "uphold" | "replace";
  judge: string;
  serial: number;
  points: number[];
}
export type State = Entry | Panel | Card | Objection | Decision;

export function label(value: unknown, description: string): string {
  if (typeof value !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(value)) {
    throw new RangeError("invalid " + description);
  }
  return value;
}

export function natural(value: unknown, description: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError("invalid " + description);
  }
  return value;
}

export function record(value: unknown, allowed: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("expected register object");
  }
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== allowed.length || allowed.some(name => !Object.hasOwn(row, name))) {
    throw new TypeError("unexpected register fields");
  }
  return row;
}

function names(value: unknown, min: number, max: number, type: string): string[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw new RangeError("invalid " + type);
  }
  const items = value.map(entry => label(entry, type)).sort();
  if (new Set(items).size !== items.length) {
    throw new RangeError("duplicate " + type);
  }
  return items;
}

function points(raw: unknown, minimum = 1) {
  if (!Array.isArray(raw) || raw.length < minimum || raw.length > 64) {
    throw new RangeError("invalid score count");
  }
  return raw.map(value => natural(value, "mark", 0, 10_000));
}

export function parseState(kind: Kind, data: unknown): State {
  if (kind === "entry") {
    const row = record(data, ["division", "competitor", "registration"]);
    return { kind, division: label(row.division, "division"), competitor: label(row.competitor, "competitor"),
      registration: label(row.registration, "registration") };
  }
  const outer = ["division", "round", "panel"];
  if (kind === "panel") {
    const row = record(data, [...outer, "judges", "programs"]);
    return {
      kind, division: label(row.division, "division"), round: parseRound(row.round),
      revision: natural(row.panel, "panel version", 1, 65535),
      judges: names(row.judges, 3, 12, "judge"), programs: names(row.programs, 1, 64, "program"),
    };
  }
  const identity = [...outer, "competitor", "judge", "serial"];
  const inner = kind === "card" ? ["program", "marks"]
    : kind === "objection" ? ["id"] : ["objection", "verdict", "points"];
  const row = record(data, [...identity, ...inner]);
  const fields = {
    division: label(row.division, "division"), round: parseRound(row.round), panel: natural(row.panel, "panel", 1, 65535),
    competitor: label(row.competitor, "competitor"), judge: label(row.judge, "judge"),
    serial: natural(row.serial, "serial", 1, 65535),
  };
  if (kind === "card") {
    return { kind, ...fields, program: label(row.program, "program"), marks: points(row.marks) };
  }
  if (kind === "objection") {
    return { kind, ...fields, id: label(row.id, "objection") };
  }
  if (row.verdict !== "uphold" && row.verdict !== "replace") {
    throw new RangeError("invalid objection verdict");
  }
  const marks = points(row.points, row.verdict === "uphold" ? 0 : 1);
  if (row.verdict === "uphold" && marks.length !== 0) {
    throw new RangeError("upholding an objection cannot supply replacement marks");
  }
  return { kind, ...fields, objection: label(row.objection, "objection"), points: marks, verdict: row.verdict };
}

export function parseRound(raw: unknown): Round {
  if (raw !== "short" && raw !== "free") {
    throw new RangeError("unknown program round");
  }
  return raw;
}
