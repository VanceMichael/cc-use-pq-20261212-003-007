import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { collectPackets } from "../src/event/material.js";
import { issue, parseReceipt, reopen } from "../src/archive/receipt.js";
import { boundedFile, loadPackets, traceCard } from "../src/archive/source.js";
import { locateReceiptEvidence, traceRoundSources } from "../src/archive/integrity.js";
import { collectForDelivery, convertEdition } from "../src/archive/transfer.js";
import { readTape, writeTape } from "../src/tape/codec.js";
import { DIVISION, collection, corruptRecord, decision, entry } from "../examples/fixtures.js";

const exec = promisify(execFile);
const runner = new URL("../src/panel-archive.js", import.meta.url).pathname;
async function temporary() {
  const dir = await mkdtemp(join(tmpdir(), "skating-review-"));
  const source = collection();
  const paths = await Promise.all(Object.entries(source).map(async ([name, buffer]) => {
    const path = join(dir, name + ".spk");
    await writeFile(path, buffer);
    return path;
  }));
  return { dir, paths };
}
const run = async (...args: string[]) => JSON.parse((await exec(process.execPath, [runner, ...args])).stdout);

test("receipt creation and reopening are stable under copy and ingress order", () => {
  const { registration, short, free, irrelevant } = collection();
  const sorted = collectPackets([registration, short, free]);
  const mixed = collectPackets([free, short, irrelevant, registration, Buffer.from(free)]);
  const output = issue(sorted, DIVISION);
  assert.deepEqual(output, issue(mixed, DIVISION));
  assert.deepEqual(output.sources.map(row => row.parcel), [10, 20, 30]);
  assert.deepEqual(reopen(mixed, output), { verified: true });
  assert.equal(parseReceipt(JSON.parse(JSON.stringify(output))).verification, output.verification);
  assert.deepEqual(output.places.map(row => row.evidence.length), [9, 9]);
  assert.ok(output.places[0].evidence.every(ref => ref.sha.length === 64));
});

test("receipt changes are rejected before recomputation", () => {
  const { registration, short, free } = collection();
  const book = collectPackets([registration, short, free]);
  const receipt = issue(book, DIVISION);
  const edit = structuredClone(receipt);
  edit.places[0].score++;
  assert.deepEqual(reopen(book, edit), { verified: false, reason: "malformed-receipt" });
  const order = structuredClone(receipt);
  order.sources.reverse();
  assert.throws(() => parseReceipt(order), /parcel/);
  const range = structuredClone(receipt);
  range.places[0].evidence[0].end = range.places[0].evidence[0].start;
  assert.throws(() => parseReceipt(range), /end/);
  const extra = { ...receipt, additional: true };
  assert.deepEqual(reopen(book, extra), { verified: false, reason: "malformed-receipt" });
});

test("detailed evidence distinguishes lost rows, altered containing files and missing files", () => {
  const { registration, short, free } = collection();
  const receipt = issue(collectPackets([registration, short, free]), DIVISION);
  const reduced = collectPackets([registration, corruptRecord(free, 1)]);
  assert.deepEqual(reopen(reduced, receipt), { verified: false, reason: "packet-sha-changed" });
  const details = locateReceiptEvidence(reduced, receipt);
  const transformed = details.ranks[0].examined;
  assert.deepEqual(transformed.filter(row => row.ref.parcel === 20).map(row => row.state), Array(3).fill("absent-parcel"));
  assert.deepEqual(transformed.filter(row => row.ref.parcel === 30).map(row => row.state),
    ["lost-record", "changed-original", "changed-original"]);
  assert.equal(details.ranks[0].matched, 3);
  assert.equal(details.ranks[1].matched, 3);
});

test("single-record proof checks receipt, claimant and physical original", () => {
  const { registration, short, free } = collection();
  const source = collectPackets([registration, short, free]);
  const receipt = issue(source, DIVISION);
  const selected = traceRoundSources(source, DIVISION, "short", "Aster");
  assert.equal(selected.found, true);
  if (selected.found) {
    assert.deepEqual(selected.sources.map(row => [row.parcel, row.numbers]), [[10, [1, 3]], [20, [1, 2, 3]]]);
  }
  assert.equal(traceRoundSources(source, DIVISION, "free", "Zed").found, false);
  const confirmed = traceCard(source, receipt, "Aster", 4, short);
  assert.deepEqual(confirmed.currentVerification, { verified: true });
  assert.equal(confirmed.category, "card");
  assert.equal(confirmed.range.parcel, 20);
  assert.throws(() => traceCard(source, receipt, "Brook", 1, short), /supplied original differ/);
  assert.throws(() => traceCard(source, receipt, "Aster", 4, corruptRecord(short, 3)), /supplied original differ/);
});

test("transfer is deterministic by source number and enforces the original byte budget", () => {
  const { registration, short, free, irrelevant } = collection();
  const original = [short, free, irrelevant, registration, Buffer.from(registration)];
  const book = collectPackets(original);
  const receipt = issue(book, DIVISION);
  const size = registration.length + short.length + free.length;
  const ready = collectForDelivery(book, original, receipt, size);
  assert.equal(ready.ready, true);
  if (ready.ready) {
    assert.equal(ready.bytes, size);
    assert.deepEqual(ready.parcels.map(row => row.parcel), [10, 20, 30]);
    assert.ok(reopen(collectPackets(ready.parcels.map(row => row.raw)), receipt).verified);
  }
  assert.deepEqual(collectForDelivery(book, original, receipt, size - 1), { ready: false, reason: "limit" });
  assert.deepEqual(collectForDelivery(book, original.filter(row => row !== short), receipt, size), { ready: false, reason: "missing-archive" });
  assert.throws(() => collectForDelivery(book, original, receipt, -1), /invalid archive transfer budget/);
});

test("edition conversion preserves business outcomes but creates a new inspectable original", () => {
  const { registration, short, free } = collection();
  const inputs = [registration, short, free];
  const printed = issue(collectPackets(inputs), DIVISION);
  const result = convertEdition(inputs, 30, 1);
  assert.equal(result.converted, true);
  if (result.converted) {
    assert.equal(result.old, 2);
    assert.equal(readTape(result.replacement).edition, 1);
    assert.deepEqual(result.releases, [DIVISION]);
    const book = collectPackets([registration, short, result.replacement]);
    assert.deepEqual(issue(book, DIVISION).places.map(row => row.score), printed.places.map(row => row.score));
    assert.deepEqual(reopen(book, printed), { verified: false, reason: "packet-sha-changed" });
  }
});

test("conversion refuses incompatible records and does not rehabilitate rejected content", () => {
  const { registration, free } = collection();
  const decisionTape = writeTape(55, 2, [decision("Aster", "free", "Chen", [])]);
  const invalid = writeTape(65, 2, [entry("unreadable label")]);
  assert.deepEqual(convertEdition([registration], 88, 2), { converted: false, failure: "missing-packet" });
  assert.deepEqual(convertEdition([decisionTape], 55, 1), { converted: false, failure: "edition-loss" });
  assert.deepEqual(convertEdition([registration, corruptRecord(free, 2)], 30, 1), { converted: false, failure: "degraded-material" });
  assert.deepEqual(convertEdition([invalid], 65, 1), { converted: false, failure: "degraded-material" });
});

test("bounded file intake rejects a directory and paths exceeding the agreed size", async t => {
  const { dir, paths } = await temporary();
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal((await loadPackets(paths)).length, 4);
  await assert.rejects(boundedFile(paths[0], 1), RangeError);
  await assert.rejects(boundedFile(dir, 100_000), RangeError);
  await assert.rejects(boundedFile(join(dir, "absent"), 100), /ENOENT/);
  assert.deepEqual(await boundedFile(paths[1], 10_000), await readFile(paths[1]));
});

test("CLI writes a receipt once and reports loss without changing the original file", async t => {
  const { dir, paths } = await temporary();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const receipt = join(dir, "decision.json");
  const printed = await run("save", DIVISION, receipt, ...paths);
  assert.equal(printed.places[0].name, "Aster");
  assert.equal(JSON.parse(await readFile(receipt, "utf8")).verification, printed.verification);
  assert.deepEqual(await run("verify", receipt, ...paths), { verified: true });
  assert.deepEqual(await run("verify", receipt, ...paths.slice(1)), { verified: false, reason: "packet-sha-changed" });
  await assert.rejects(run("save", DIVISION, receipt, ...paths), /EEXIST/);
  assert.equal(JSON.parse(await readFile(receipt, "utf8")).verification, printed.verification);
});

test("CLI preserves separate diagnostics for bad arguments and budget rejection", async t => {
  const { dir, paths } = await temporary();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const receipt = join(dir, "decision.json");
  await run("save", DIVISION, receipt, ...paths);
  await assert.rejects(run("transfer", receipt, "00", ...paths), /invalid byte limit/);
  assert.deepEqual(await run("transfer", receipt, "1", ...paths), { ready: false, reason: "limit" });
  await assert.rejects(run("compare", DIVISION, paths[0], "--"), /separate existing/);
  await assert.rejects(run("panel-change", DIVISION, "short", "Aster", "4", "1", ...paths), /older/);
});
