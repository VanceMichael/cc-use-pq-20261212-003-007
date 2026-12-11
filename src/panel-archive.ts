import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { boundedFile, loadPackets, readArchive, readReceiptFile, traceCard } from "./archive/source.js";
import { issue, reopen } from "./archive/receipt.js";
import { collectForDelivery, convertEdition } from "./archive/transfer.js";
import { collectPackets, label, parseRound } from "./event/material.js";
import { finalStandings, roundStandings } from "./event/standings.js";
import { diffStandings, inventory, reportedIssues } from "./event/audit.js";
import { compareJudges, divisionReadiness } from "./event/comparison.js";
import { appealRegister, unresolvedCards } from "./event/appeals.js";
import { panelHistory, panelTransition } from "./event/panel-history.js";
import { locateReceiptEvidence, traceRoundSources } from "./archive/integrity.js";
import { divisionDossier } from "./archive/dossier.js";
import { LIMITS } from "./tape/codec.js";

function need(args: string[], n: number, field: string): string {
  if (!args[n]) {
    throw new RangeError("missing " + field);
  }
  return args[n];
}

function positive(value: string, field: string, max = 0xffffffff): number {
  if (!/^[1-9][0-9]{0,10}$/.test(value)) {
    throw new RangeError("invalid " + field);
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n > max) {
    throw new RangeError("invalid " + field);
  }
  return n;
}

export const HELP = [
  "source PACK...",
  "final|report|readiness|dossier DIVISION PACK...",
  "round|review|panels DIVISION ROUND PACK...",
  "appeals|round-sources DIVISION ROUND COMPETITOR PACK...",
  "panel-change DIVISION ROUND COMPETITOR OLDER NEWER PACK...",
  "unresolved DIVISION MAX PACK...",
  "evidence RECEIPT PACK...",
  "mates DIVISION ROUND JUDGE1 JUDGE2 PACK...",
  "save DIVISION RECEIPT PACK...",
  "verify RECEIPT PACK...",
  "trace RECEIPT COMPETITOR ORDINAL ORIGINAL PACK...",
  "transfer RECEIPT BYTES PACK...",
  "compare DIVISION BEFORE... -- AFTER...",
  "convert PARCEL EDITION OUTPUT PACK...",
].join("\n");

export async function command(params: string[]) {
  const [cmd, ...args] = params;
  if (cmd === "dossier") {
    const division = label(need(args, 0, "division"), "division");
    return divisionDossier(await readArchive(args.slice(1)), division);
  }
  if (cmd === "source") {
    return inventory(await readArchive(args));
  }
  if (cmd === "verify") {
    return reopen(await readArchive(args.slice(1)), await readReceiptFile(need(args, 0, "receipt")));
  }
  if (cmd === "evidence") {
    return locateReceiptEvidence(await readArchive(args.slice(1)), await readReceiptFile(need(args, 0, "receipt")));
  }
  if (cmd === "unresolved") {
    return unresolvedCards(await readArchive(args.slice(2)), label(need(args, 0, "division"), "division"),
      positive(need(args, 1, "maximum"), "maximum", 30_000));
  }
  if (cmd === "appeals" || cmd === "round-sources" || cmd === "panel-change") {
    const division = label(need(args, 0, "division"), "division");
    const round = parseRound(need(args, 1, "round"));
    const name = label(need(args, 2, "name"), "name");
    if (cmd === "panel-change") {
      return panelTransition(await readArchive(args.slice(5)), division, round, name,
        positive(need(args, 3, "older"), "older", 65535), positive(need(args, 4, "newer"), "newer", 65535));
    }
    const book = await readArchive(args.slice(3));
    return cmd === "round-sources" ? traceRoundSources(book, division, round, name) : appealRegister(book, division, round, name);
  }
  if (cmd === "trace") {
    const receipt = await readReceiptFile(need(args, 0, "receipt"));
    const person = label(need(args, 1, "competitor"), "competitor");
    const number = positive(need(args, 2, "ordinal"), "ordinal");
    const original = await boundedFile(need(args, 3, "original packet"), LIMITS.file);
    return traceCard(await readArchive(args.slice(4)), receipt, person, number, original);
  }
  if (cmd === "transfer") {
    const receipt = await readReceiptFile(need(args, 0, "receipt"));
    const max = positive(need(args, 1, "byte limit"), "byte limit", LIMITS.input);
    const buffers = await loadPackets(args.slice(2));
    const delivery = collectForDelivery(collectPackets(buffers), buffers, receipt, max);
    return delivery.ready ? { ready: true, bytes: delivery.bytes,
      parcels: delivery.parcels.map(row => ({ parcel: row.parcel, base64: row.raw.toString("base64") })) } : delivery;
  }
  if (cmd === "compare") {
    const division = label(need(args, 0, "division"), "division");
    const boundary = args.indexOf("--", 1);
    if (boundary <= 1 || boundary === args.length - 1 || args.slice(boundary + 1).includes("--")) {
      throw new RangeError("separate existing and new input using --");
    }
    const before = await readArchive(args.slice(1, boundary));
    const after = await readArchive(args.slice(boundary + 1));
    return diffStandings(before, after, division);
  }
  if (cmd === "convert") {
    const parcel = positive(need(args, 0, "parcel"), "parcel");
    const edition = positive(need(args, 1, "edition"), "edition", 2) as 1 | 2;
    const output = need(args, 2, "output");
    const converted = convertEdition(await loadPackets(args.slice(3)), parcel, edition);
    if (converted.converted) {
      await writeFile(output, converted.replacement, { flag: "wx" });
      return { converted: true, edition, oldEdition: converted.old, bytes: converted.replacement.length,
        divisions: converted.releases };
    }
    return converted;
  }
  if (cmd === "round" || cmd === "review" || cmd === "mates" || cmd === "panels") {
    const division = label(need(args, 0, "division"), "division");
    const round = parseRound(need(args, 1, "round"));
    if (cmd === "mates") {
      const first = label(need(args, 2, "judge"), "judge");
      const second = label(need(args, 3, "judge"), "judge");
      return compareJudges(await readArchive(args.slice(4)), division, round, first, second);
    }
    const book = await readArchive(args.slice(2));
    if (cmd === "panels") {
      return panelHistory(book, division, round);
    }
    return cmd === "round" ? roundStandings(book, division, round) : reportedIssues(book, division, round);
  }
  if (cmd === "final" || cmd === "report" || cmd === "save" || cmd === "readiness") {
    const division = label(need(args, 0, "division"), "division");
    const path = cmd === "save" ? need(args, 1, "receipt output") : "";
    const book = await readArchive(args.slice(path ? 2 : 1));
    if (cmd === "final") {
      return finalStandings(book, division);
    }
    if (cmd === "readiness") {
      return divisionReadiness(book, division);
    }
    const receipt = issue(book, division);
    if (path) {
      await writeFile(path, JSON.stringify(receipt) + "\n", { flag: "wx" });
    }
    return receipt;
  }
  throw new RangeError(HELP);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    process.stdout.write(JSON.stringify(await command(process.argv.slice(2)), null, 2) + "\n");
  } catch (error) {
    process.exitCode = 1;
    process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  }
}
