import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { decodeRuns, encodeRuns, LIMITS, readTape, writeTape } from "../src/tape/codec.js";
import { collectPackets, parseState } from "../src/event/material.js";
import { inventory } from "../src/event/audit.js";
import { card, collection, corruptRecord, entry, panel } from "../examples/fixtures.js";

const double = (copy: Buffer, n: number, field: number) => copy.readUInt32BE(24 + 20 * (n - 1) + field);
const set = (copy: Buffer, n: number, field: number, value: number) => copy.writeUInt32BE(value, 24 + 20 * (n - 1) + field);

test("editions retain both structured values and hashes of the stored form", () => {
  const values = [entry("Aster"), panel("free"), card("Aster", "free", "Chen", [2, 6])];
  const uncompressed = readTape(writeTape(4, 1, values));
  const packed = readTape(writeTape(4, 2, values));
  assert.equal(uncompressed.edition, 1);
  assert.equal(packed.edition, 2);
  assert.equal(packed.parcel, 4);
  assert.notEqual(uncompressed.sha, packed.sha);
  for (const original of [uncompressed, packed]) {
    assert.deepEqual(original.problems, []);
    assert.deepEqual(original.values.map(({ ref, ...value }) => value), values);
    assert.deepEqual(original.values.map(({ ref }) => ref.number), [1, 2, 3]);
    assert.ok(original.values.every(({ ref }) => ref.end > ref.start && ref.sha.length === 64));
  }
});

test("run lengths split at 255 and decode to exactly the size requested", () => {
  const input = Buffer.concat([Buffer.alloc(511, 8), Buffer.from([1, 2, 3]), Buffer.alloc(255, 0)]);
  const bytes = encodeRuns(input);
  assert.deepEqual(bytes, Buffer.from([255, 8, 255, 8, 1, 8, 1, 1, 1, 2, 1, 3, 255, 0]));
  assert.deepEqual(decodeRuns(bytes, input.length), input);
  for (const n of [255, input.length - 1, input.length + 1, 32_769]) {
    assert.throws(() => decodeRuns(bytes, n), RangeError);
  }
  assert.throws(() => decodeRuns(Buffer.from([0, 1, 2, 1]), 2), /boundary/);
  assert.throws(() => decodeRuns(Buffer.from([3]), 3), /packed length/);
  assert.throws(() => encodeRuns(Buffer.alloc(0)), /length/);
  assert.throws(() => encodeRuns(Buffer.alloc(LIMITS.body + 1)), /length/);
});

test("bounded run encoding preserves the full byte range", () => {
  for (const bytes of [1, 7, 255, 256, 4_096, LIMITS.body]) {
    const input = Buffer.from(Array.from({ length: bytes }, (_, at) => (at * 53 + (at >>> 3)) % 256));
    const packed = encodeRuns(input);
    assert.ok(packed.length <= bytes * 2);
    assert.deepEqual(decodeRuns(packed, bytes), input);
  }
});

test("fixed header failures reject the packet before reading any rows", () => {
  const { registration } = collection();
  const variants: Array<[(copy: Buffer) => void, RegExp]> = [
    [bytes => bytes.write("NOPE", 0), /unreadable/],
    [bytes => bytes.writeUInt8(3, 4), /edition/],
    [bytes => bytes.writeUInt8(1, 5), /attributes/],
    [bytes => bytes.writeUInt16BE(1, 6), /attributes/],
    [bytes => bytes.writeUInt32BE(0, 8), /parcel/],
    [bytes => bytes.writeUInt32BE(LIMITS.blocks + 1, 12), /directory count/],
    [bytes => bytes.writeUInt32BE(25, 16), /directory/],
    [bytes => bytes.writeUInt32BE(LIMITS.totalOutput + 1, 20), /expansion budget/],
  ];
  for (const [change, error] of variants) {
    const bytes = Buffer.from(registration);
    change(bytes);
    assert.throws(() => readTape(bytes), error);
  }
  for (const length of [0, 4, 23, 103]) {
    assert.throws(() => readTape(registration.subarray(0, length)), RangeError);
  }
});

test("valid zero-row packets are recognized without inventing any records", () => {
  const empty = writeTape(9, 2, []);
  assert.equal(empty.length, 24);
  const decoded = readTape(empty);
  assert.equal(decoded.parcel, 9);
  assert.deepEqual(decoded.values, []);
  assert.deepEqual(decoded.problems, []);
  assert.throws(() => writeTape(0, 2, []), /parcel/);
  assert.throws(() => writeTape(9, 1, Array.from({ length: 2049 }, () => entry("Aster"))), /record count/);
});

test("truncation only excludes the incomplete last record when the directory survived", () => {
  const { registration } = collection();
  const original = readTape(registration);
  const edited = registration.subarray(0, registration.length - 1);
  const decoded = readTape(edited);
  assert.deepEqual(decoded.values, original.values.slice(0, 3));
  assert.deepEqual(decoded.problems, [{ number: 4, start: original.values[3].ref.start, failure: "bounds" }]);
  assert.notEqual(decoded.sha, original.sha);
});

test("invalid physical locators leave distant entries readable", () => {
  const { registration } = collection();
  const scenarios: Array<[(copy: Buffer) => void, number]> = [
    [copy => { set(copy, 2, 4, 12); }, 12],
    [copy => { set(copy, 2, 4, copy.length); }, registration.length],
    [copy => { set(copy, 2, 8, 0); }, double(registration, 2, 4)],
    [copy => { set(copy, 2, 8, 0xffffffff); }, double(registration, 2, 4)],
    [copy => { set(copy, 2, 12, LIMITS.body + 1); }, double(registration, 2, 4)],
    [copy => copy.writeUInt8(1, 24 + 20 + 3), double(registration, 2, 4)],
  ];
  for (const [edit, start] of scenarios) {
    const copy = Buffer.from(registration);
    edit(copy);
    const tape = readTape(copy);
    assert.deepEqual(tape.values.map(row => row.ref.number), [1, 3, 4]);
    assert.deepEqual(tape.problems, [{ number: 2, start, failure: "bounds" }]);
  }
});

test("overlap excludes both claimants and preserves the rest of the file", () => {
  const { registration } = collection();
  const copy = Buffer.from(registration);
  const third = double(copy, 3, 4);
  set(copy, 3, 4, third - 1);
  const observed = readTape(copy);
  assert.deepEqual(observed.values.map(row => row.ref.number), [1, 4]);
  assert.deepEqual(observed.problems.map(row => [row.number, row.failure]), [[2, "overlap"], [3, "overlap"]]);
});

test("duplicate directory numbers invalidate both claims despite distinct bounds", () => {
  const { registration } = collection();
  const copy = Buffer.from(registration);
  copy.writeUInt16BE(1, 24 + 20);
  const decoded = readTape(copy);
  assert.deepEqual(decoded.values.map(row => row.ref.number), [3, 4]);
  assert.deepEqual(decoded.problems.map(row => [row.number, row.failure]), [[1, "number"], [1, "number"]]);
});

test("bad payload hashes and malformed text use distinguishable diagnoses", () => {
  const { registration } = collection();
  assert.equal(readTape(corruptRecord(registration, 1)).problems[0].failure, "hash");
  const copy = Buffer.from(registration);
  const start = double(copy, 1, 4);
  const size = double(copy, 1, 8);
  copy[start] = 255;
  const digest = createHash("sha256").update(copy.subarray(start, start + size)).digest();
  set(copy, 1, 16, digest.readUInt32BE(0));
  const decoded = readTape(copy);
  assert.deepEqual(decoded.values.map(row => row.ref.number), [2, 3, 4]);
  assert.equal(decoded.problems[0].failure, "text");
});

test("aggregate budget limits expansion before allocating the next record", () => {
  const { free } = collection();
  const copy = Buffer.from(free);
  copy.writeUInt32BE(double(free, 1, 12), 20);
  const decoded = readTape(copy);
  assert.deepEqual(decoded.values.map(row => row.ref.number), [1]);
  assert.deepEqual(decoded.problems.map(row => row.failure), Array(5).fill("codec"));
});

test("originals are accepted once with duplicates reported independently", () => {
  const { registration, short } = collection();
  const book = collectPackets([short, registration, Buffer.from(registration)]);
  assert.equal(book.entries.length, 10);
  const state = inventory(book);
  assert.deepEqual(state.packets.map(row => [row.id, row.duplicate, row.readable]), [[10, 1, 4], [20, 0, 6]]);
  assert.deepEqual(state.diagnostics, []);
  assert.deepEqual(state.divisions, ["Youth"]);
});

test("different copies, unknown files, and malformed business records give distinct intake outcomes", () => {
  const { registration, short } = collection();
  const replacement = writeTape(10, 1, [entry("Cedar")]);
  const malformed = writeTape(13, 2, [entry("Aster"), { kind: "card", data: { division: "Youth" } }]);
  const book = collectPackets([registration, short, malformed, Buffer.from("unknown"), replacement]);
  assert.deepEqual(Array.from(book.accepted.keys()), [13, 20]);
  assert.equal(book.entries.length, 7);
  assert.deepEqual(book.notes.map(row => [row.index, row.parcel]), [[0, 10], [2, 13], [3, undefined], [4, 10]]);
  assert.equal(book.notes[0].detail, "competing packet original");
  assert.match(book.notes[1].detail, /fields/);
});

test("typed rows reject surplus, inconsistent and unsafe application values", () => {
  assert.throws(() => parseState("entry", { division: "Youth", competitor: "Aster", registration: "/" }), /registration/);
  assert.throws(() => parseState("entry", { division: "Youth", competitor: "Aster", registration: "R1", extra: 3 }), /fields/);
  assert.throws(() => parseState("card", card("Aster", "short", "Chen", [10_001]).data), /mark/);
  assert.throws(() => parseState("card", card("Aster", "short", "Chen", [0.5]).data), /mark/);
  assert.throws(() => parseState("panel", panel("short", 1, ["Chen", "Chen", "Lu"]).data), /duplicate/);
  assert.throws(() => collectPackets(Array.from({ length: 33 }, () => Buffer.alloc(0))), /input limit/);
});

test("business rows are never invented for undecodable or unsupported categories", () => {
  const { registration } = collection();
  const prior = readTape(registration);
  const copy = Buffer.from(registration);
  copy.writeUInt8(255, 24 + 20 * 2 + 2);
  const observed = readTape(copy);
  assert.deepEqual(observed.values, [prior.values[0], prior.values[1], prior.values[3]]);
  assert.deepEqual(observed.problems, [{ number: 3, start: prior.values[2].ref.start, failure: "type" }]);
  const book = collectPackets([copy]);
  assert.equal(book.entries.filter(row => row.value.kind === "panel").length, 1);
  assert.equal(book.entries.filter(row => row.value.kind === "entry").length, 2);
  assert.equal(book.notes.length, 0);
});
