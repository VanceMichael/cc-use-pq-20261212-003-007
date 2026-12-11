import assert from "node:assert/strict";
import { collectPackets } from "../src/event/material.js";
import { finalStandings } from "../src/event/standings.js";
import { divisionDossier } from "../src/archive/dossier.js";
import { issue, reopen } from "../src/archive/receipt.js";
import { collectForDelivery } from "../src/archive/transfer.js";
import { DIVISION, collection, corruptRecord } from "./fixtures.js";

const { registration, short, free, irrelevant } = collection();
const degraded = collectPackets([corruptRecord(free, 1), irrelevant, short, registration]);
const draft = divisionDossier(degraded, DIVISION);
assert.equal(draft.ready, false);
assert.deepEqual(draft.holds.map(row => [row.competitor, row.round, row.reason]), [["Aster", "free", "judge-cards"]]);
assert.deepEqual(finalStandings(degraded, DIVISION).places.map(place => place.name), ["Brook"]);
const originals = [free, irrelevant, short, registration];
const complete = collectPackets(originals);
const receipt = issue(complete, DIVISION);
assert.deepEqual(receipt.places.map(place => [place.name, place.rank, place.score]), [["Aster", 1, 163], ["Brook", 2, 137]]);
const size = registration.length + short.length + free.length;
const selected = collectForDelivery(complete, originals, receipt, size);
assert.equal(selected.ready, true);
if (selected.ready) {
  const received = collectPackets(selected.parcels.map(row => row.raw).reverse());
  assert.deepEqual(reopen(received, receipt), { verified: true });
}
assert.deepEqual(collectForDelivery(complete, originals, receipt, size - 1), { ready: false, reason: "limit" });
console.log(JSON.stringify({ blocked: draft.holds.map(row => row.competitor), ranking: receipt.places.map(row => row.name),
  verified: true, transferBytes: size }));
