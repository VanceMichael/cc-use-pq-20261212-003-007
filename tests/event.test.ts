import test from "node:test";
import assert from "node:assert/strict";
import { collectPackets } from "../src/event/material.js";
import { compareJudges, divisionReadiness } from "../src/event/comparison.js";
import { appealRegister, unresolvedCards } from "../src/event/appeals.js";
import { diffStandings, reportedIssues } from "../src/event/audit.js";
import { finalStandings, roundStandings } from "../src/event/standings.js";
import { panelHistory, panelTransition } from "../src/event/panel-history.js";
import { divisionDossier } from "../src/archive/dossier.js";
import { writeTape } from "../src/tape/codec.js";
import { DIVISION, PANEL, card, collection, corruptRecord, decision, entry, objection, panel } from "../examples/fixtures.js";

const roster = () => writeTape(1, 1, [entry("Aster"), panel("short")]);
const base = () => PANEL.map((judge, i) => card("Aster", "short", judge, [20 + i, 3 + 2 * i]));
const compare = () => [roster(), writeTape(2, 1, base())];

test("complete results apply each round's score and retain the source of every score", () => {
  const { registration, short, free } = collection();
  const book = collectPackets([free, registration, short]);
  const result = finalStandings(book, DIVISION);
  assert.deepEqual(result.held, []);
  assert.deepEqual(result.places.map(row => [row.name, row.rank, row.short, row.free, row.total]),
    [["Aster", 1, 84, 79, 163], ["Brook", 2, 71, 66, 137]]);
  assert.deepEqual(result.preliminary.short[0].marks, [72, 12]);
  assert.deepEqual(new Set(result.places[0].evidence.map(row => row.parcel)), new Set([10, 20, 30]));
  assert.deepEqual(divisionReadiness(book, DIVISION).pending.map(row => row.byState), [{ scored: 2 }, { scored: 2 }]);
});

test("one corrupt card holds only its corresponding candidate and round", () => {
  const { registration, short, free } = collection();
  const book = collectPackets([registration, short, corruptRecord(free, 1)]);
  const standings = finalStandings(book, DIVISION);
  assert.deepEqual(standings.places.map(row => row.name), ["Brook"]);
  assert.deepEqual(standings.held, [{ name: "Aster", short: "scored", free: "judge-cards" }]);
  const report = reportedIssues(book, DIVISION, "free");
  assert.deepEqual(report.status, { "missing-card": 1 });
  assert.equal(report.candidates[0].pending[0].judge, "Chen");
  assert.deepEqual(report.candidates[0].pending[0].source, []);
  assert.deepEqual(reportedIssues(book, DIVISION, "short").candidates, []);
});

test("semantic copies remain auditable, and a competing same-serial score holds release", () => {
  const first = card("Aster", "short", "Chen", [20, 3]);
  const repeated = writeTape(3, 2, [first]);
  const entered = collectPackets([...compare(), repeated]);
  const [result] = roundStandings(entered, DIVISION, "short");
  assert.equal(result.score, 26);
  assert.deepEqual(result.judges[0].sources.map(row => row.parcel), [2, 3]);
  const conflicting = writeTape(4, 1, [card("Aster", "short", "Chen", [20, 7])]);
  const altered = collectPackets([...compare(), repeated, conflicting]);
  const [blocked] = roundStandings(altered, DIVISION, "short");
  assert.equal(blocked.state, "judge-cards");
  assert.equal(blocked.judges[0].state, "conflicting-card");
  assert.deepEqual(blocked.judges[0].sources.map(row => row.parcel), [2, 3, 4]);
});

test("newer cards replace stale cards and their objections", () => {
  const correction = writeTape(3, 2, [
    objection("Aster", "short", "Chen"),
    card("Aster", "short", "Chen", [40, 10], { serial: 2 }),
  ]);
  const book = collectPackets([...compare(), correction]);
  const [standing] = roundStandings(book, DIVISION, "short");
  assert.equal(standing.state, "scored");
  assert.deepEqual(standing.judges[0].marks, [40, 10]);
  assert.deepEqual(standing.marks, [22, 7]);
  const appeal = appealRegister(book, DIVISION, "short", "Aster").requests[0];
  assert.equal(appeal.applies, false);
  assert.deepEqual(appeal.decisions, []);
});

test("unresolved appeals withhold the score until an exact matching valid decision arrives", () => {
  const appeal = writeTape(3, 1, [objection("Aster", "short", "Chen")]);
  const waiting = collectPackets([...compare(), appeal]);
  assert.deepEqual(unresolvedCards(waiting, DIVISION, 10).rows,
    [{ round: "short", competitor: "Aster", judge: "Chen", state: "missing-decision" }]);
  const wrong = writeTape(4, 2, [decision("Aster", "short", "Chen", [50, 50], "O2")]);
  assert.equal(roundStandings(collectPackets([...compare(), appeal, wrong]), DIVISION, "short")[0].state, "judge-cards");
  const valid = writeTape(5, 2, [decision("Aster", "short", "Chen", [50, 50])]);
  const complete = collectPackets([...compare(), appeal, wrong, valid]);
  const [score] = roundStandings(complete, DIVISION, "short");
  assert.equal(score.state, "scored");
  assert.deepEqual(score.judges[0].marks, [50, 50]);
  assert.deepEqual(score.judges[0].sources.map(row => row.parcel), [2, 3, 5]);
  assert.deepEqual(appealRegister(complete, DIVISION, "short", "Aster").requests[0].decisions.map(row => row.ref.parcel), [5]);
});

test("conflicting decisions and invalid score shape are distinguishable from absence", () => {
  const appeal = writeTape(3, 1, [objection("Aster", "short", "Chen")]);
  const incorrect = writeTape(4, 2, [decision("Aster", "short", "Chen", [100])]);
  const duplicate = writeTape(5, 2, [decision("Aster", "short", "Chen", [])]);
  const bad = collectPackets([...compare(), appeal, incorrect]);
  const both = collectPackets([...compare(), appeal, incorrect, duplicate]);
  assert.equal(roundStandings(bad, DIVISION, "short")[0].judges[0].state, "different-mark-count");
  assert.equal(roundStandings(both, DIVISION, "short")[0].judges[0].state, "conflicting-decision");
  assert.equal(roundStandings(collectPackets([...compare(), appeal, duplicate]), DIVISION, "short")[0].score, 26);
});

test("panel history keeps older rows, and the active round requires cards for the new roster", () => {
  const revised = writeTape(3, 2, [
    panel("short", 2, ["Chen", "Lu", "Xing"]),
    card("Aster", "short", "Chen", [23, 2], { version: 2 }),
    card("Aster", "short", "Lu", [25, 3], { version: 2 }),
  ]);
  const book = collectPackets([...compare(), revised]);
  assert.deepEqual(panelHistory(book, DIVISION, "short").map(row => row.panel), [1, 2]);
  assert.equal(roundStandings(book, DIVISION, "short")[0].state, "judge-cards");
  const difference = panelTransition(book, DIVISION, "short", "Aster", 1, 2);
  assert.equal(difference.valid, true);
  if (difference.valid) {
    assert.deepEqual(difference.changed.map(row => [row.judge, row.old, row.current]),
      [["Chen", "accepted", "accepted"], ["Lu", "accepted", "accepted"],
        ["Sun", "accepted", "not-assigned"], ["Xing", "not-assigned", "missing-card"]]);
  }
});

test("disputed roster and duplicate registration do not select an arbitrary winner", () => {
  const one = writeTape(3, 2, [panel("short", 2, ["Chen", "Lu", "Xing"])]);
  const two = writeTape(4, 1, [panel("short", 2, ["Chen", "Lu", "Zheng"])]);
  const book = collectPackets([...compare(), one, two]);
  assert.equal(panelHistory(book, DIVISION, "short").at(-1)?.state, "contested");
  assert.equal(roundStandings(book, DIVISION, "short")[0].state, "contested-panel");
  assert.equal(panelTransition(book, DIVISION, "short", "Aster", 1, 2).valid, false);
  assert.throws(() => panelTransition(book, DIVISION, "short", "Aster", 2, 1), /older/);
  const conflicting = writeTape(5, 1, [entry("Aster", DIVISION, "Override")]);
  assert.equal(roundStandings(collectPackets([...compare(), conflicting]), DIVISION, "short")[0].state, "conflicted-entry");
});

test("side-by-side judge report includes compatible marks and list of omitted competitors", () => {
  const { registration, short, free } = collection();
  const result = compareJudges(collectPackets([registration, corruptRecord(free, 1), short]), DIVISION, "free", "Chen", "Sun");
  assert.deepEqual(result.incomplete, ["Aster"]);
  assert.deepEqual(result.matches.map(row => [row.name, row.differences, row.maxDifference]), [["Brook", [4, 2], 4]]);
  assert.throws(() => compareJudges(collectPackets([]), DIVISION, "free", "Chen", "Chen"), /different judges/);
});

test("dossier describes uncovered cards, unused divisions, and blockers at their correct scope", () => {
  const { registration, short, free, irrelevant } = collection();
  const extra = writeTape(40, 1, [card("Visitor", "free", "Chen", [2]), entry("Guest", "Open")]);
  const data = collectPackets([registration, short, corruptRecord(free, 1), extra, irrelevant, Buffer.alloc(0)]);
  const view = divisionDossier(data, DIVISION);
  assert.equal(view.ready, false);
  assert.deepEqual(view.completed, [{ name: "Brook", rank: 1, score: 137 }]);
  assert.deepEqual(view.holds.map(row => [row.competitor, row.round]), [["Aster", "free"]]);
  assert.deepEqual(view.orphanCards.map(row => [row.competitor, row.short.length, row.free.length]), [["Visitor", 0, 1]]);
  assert.deepEqual(view.origins.map(row => row.parcel), [10, 20, 30, 40]);
  assert.equal(view.origins[2].unreadable[0].failure, "hash");
  assert.equal(view.unidentifiedIntake[0].index, 5);
});

test("comparison explains impact of a lost record as well as direct score changes", () => {
  const { registration, short, free } = collection();
  const before = collectPackets([registration, free, short]);
  const after = collectPackets([registration, corruptRecord(free, 1), short]);
  const report = diffStandings(before, after, DIVISION);
  assert.deepEqual(report.packetChanges, [30]);
  assert.deepEqual(report.movements.map(row => [row.name, row.rankBefore, row.rankAfter, row.heldAfter]),
    [["Aster", 1, null, ["scored", "judge-cards"]], ["Brook", 2, 1, []]]);
  assert.deepEqual(diffStandings(before, before, DIVISION).movements, []);
});

test("waiting-card report provides stable bounded subsets and total", () => {
  const book = collectPackets([roster()]);
  const partial = unresolvedCards(book, DIVISION, 2);
  assert.equal(partial.count, 3);
  assert.equal(partial.partial, true);
  assert.deepEqual(partial.rows.map(row => row.judge), ["Chen", "Lu"]);
  const full = unresolvedCards(book, DIVISION, 3);
  assert.equal(full.partial, false);
  assert.equal(full.rows[2].judge, "Sun");
  assert.throws(() => unresolvedCards(book, DIVISION, 0), /budget/);
});

test("authorized program disagreement and mark shape are independent hold states", () => {
  const enrollment = writeTape(1, 1, [
    entry("Aster"),
    panel("short", 1, PANEL, ["Classic", "New"]),
  ]);
  const alternate = writeTape(2, 2, [
    card("Aster", "short", "Chen", [2, 7]),
    card("Aster", "short", "Lu", [5, 6], { program: "New" }),
    card("Aster", "short", "Sun", [8, 5]),
  ]);
  const mismatch = roundStandings(collectPackets([enrollment, alternate]), DIVISION, "short")[0];
  assert.equal(mismatch.state, "conflicting-program");
  assert.equal(mismatch.score, null);
  assert.ok(mismatch.judges.every(row => row.state === "accepted"));
  const unequal = writeTape(2, 1, [
    card("Aster", "short", "Chen", [2, 7]),
    card("Aster", "short", "Lu", [5]),
    card("Aster", "short", "Sun", [8, 5]),
  ]);
  const different = roundStandings(collectPackets([enrollment, unequal]), DIVISION, "short")[0];
  assert.equal(different.state, "incompatible-score-shape");
  assert.deepEqual(different.marks, []);
});

test("score ties share a place and free performance breaks total-score ties", () => {
  const contestants = [
    { name: "Aster", short: 11, free: 9 },
    { name: "Brook", short: 11, free: 9 },
    { name: "Cedar", short: 13, free: 7 },
    { name: "Dawn", short: 5, free: 7 },
  ];
  const registration = writeTape(1, 1, [
    panel("short"), panel("free"), ...contestants.map(row => entry(row.name)),
  ]);
  const cards = contestants.flatMap(({ name, short, free }) =>
    PANEL.flatMap(judge => [card(name, "free", judge, [free]), card(name, "short", judge, [short])]));
  const book = collectPackets([writeTape(2, 2, cards.reverse()), registration]);
  const final = finalStandings(book, DIVISION);
  assert.deepEqual(final.places.map(row => [row.name, row.rank, row.total, row.free]),
    [["Aster", 1, 20, 9], ["Brook", 1, 20, 9], ["Cedar", 3, 20, 7], ["Dawn", 4, 12, 7]]);
  assert.equal(final.held.length, 0);
});
