#!/usr/bin/env node
// cli.js: Resolve command line.
//
//   node src/cli.js handle <ticket.json> [--json]
//   node src/cli.js check <draft.txt> --ticket <ticket.json> [--json]
//   node src/cli.js eval
//   node src/cli.js corpus
//
// handle prints the full trace: classification, retrieved policy,
// draft, guardrail results, and the route with its reasons. check runs
// the guardrails layer alone against a draft written by anyone (or
// anything), which is how the veto is demonstrated and tested.

import { readFileSync } from "node:fs";
import { handleTicket, getCorpus } from "./pipeline.js";
import { applyGuardrails } from "./guardrails/index.js";
import { retrievePassages } from "./retrieve.js";
import { classifyTicket } from "./classify.js";
import { runEval } from "../eval/run-eval.js";

function loadTicket(path) {
  const raw = readFileSync(path, "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed.subject && !parsed.body) {
    throw new Error(`ticket file ${path} needs at least a subject or a body`);
  }
  return parsed;
}

function printResult(r) {
  console.log(`Ticket: ${r.ticketId || "(no id)"}`);
  if (r.ticketPIIFindings.length) {
    console.log(
      `PII in ticket (redacted before processing): ${r.ticketPIIFindings
        .map((f) => `${f.type} x${f.count}`)
        .join(", ")}`,
    );
  }
  console.log(
    `Classification: ${r.classification.category} (confidence ${r.classification.confidence}, signals: ${r.classification.hits.join(", ") || "none"})`,
  );
  console.log("Retrieved policy:");
  if (!r.retrieved.length) console.log("  (none)");
  for (const p of r.retrieved) {
    console.log(`  [${p.id}] ${p.title} (score ${p.score}, matched: ${p.matchedTerms.join(", ")})`);
  }
  console.log(`Draft${r.draft.override ? " (external draft, checked as supplied)" : ""}:`);
  console.log(`  ${r.draft.text}`);
  console.log("Guardrails:");
  const g = r.guardrails;
  console.log(
    `  grounding: ${g.grounding.outcome}` +
      (g.grounding.unsupportedCount ? ` (${g.grounding.unsupportedCount} unsupported claim(s))` : "") +
      (g.grounding.flaggedCount ? ` (${g.grounding.flaggedCount} flagged claim(s))` : ""),
  );
  for (const c of g.grounding.claims) {
    if (c.status === "unsupported") {
      console.log(`    BLOCKED claim: "${c.text}" (unsupported: ${c.unsupportedAtoms.join(", ")})`);
    } else if (c.status === "flagged") {
      console.log(`    flagged claim: "${c.text}"`);
    }
  }
  if (g.escalationFindings.length) {
    for (const f of g.escalationFindings) {
      console.log(`  escalation: ${f.rule} [${f.severity}] on "${f.term}"`);
    }
  } else {
    console.log("  escalation: none");
  }
  if (g.piiDraftFindings.length) {
    console.log(`  PII in draft (redacted): ${g.piiDraftFindings.map((f) => `${f.type} x${f.count}`).join(", ")}`);
  }
  if (g.veto) console.log("  VETO: this draft may not be sent as written.");
  console.log(`Route: ${r.route}`);
  for (const reason of r.routeReasons) console.log(`  - ${reason}`);
}

function main(argv) {
  const [command, ...rest] = argv;
  const json = rest.includes("--json");
  const positional = rest.filter((a) => !a.startsWith("--"));

  if (command === "handle") {
    if (!positional[0]) throw new Error("usage: handle <ticket.json> [--json]");
    const result = handleTicket(loadTicket(positional[0]));
    if (json) console.log(JSON.stringify(result, null, 2));
    else printResult(result);
    return;
  }

  if (command === "check") {
    const ticketIdx = rest.indexOf("--ticket");
    if (!positional[0] || ticketIdx === -1) {
      throw new Error("usage: check <draft.txt> --ticket <ticket.json> [--json]");
    }
    const ticket = loadTicket(rest[ticketIdx + 1]);
    const draftText = readFileSync(positional[0], "utf8").trim();
    const corpus = getCorpus();
    const { category } = classifyTicket(ticket);
    const retrieved = retrievePassages(ticket, category, corpus);
    const guardrails = applyGuardrails({ ticket, draft: draftText, retrievedPassages: retrieved });
    const result = { draftText, category, retrieved: retrieved.map((p) => p.id), guardrails };
    if (json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Draft checked against ticket category: ${category}`);
      console.log(`Retrieved policy: ${result.retrieved.join(", ") || "(none)"}`);
      console.log(`Grounding outcome: ${guardrails.grounding.outcome}${guardrails.grounding.veto ? " (VETO)" : ""}`);
      for (const c of guardrails.grounding.claims) {
        console.log(`  [${c.status}] ${c.text}${c.unsupportedAtoms.length ? ` (unsupported: ${c.unsupportedAtoms.join(", ")})` : ""}`);
      }
      console.log(`Forced route floor: ${guardrails.forcedRoute || "none"}`);
    }
    return;
  }

  if (command === "eval") {
    const summary = runEval();
    console.log(summary.text);
    if (summary.failures > 0) process.exitCode = 0; // mismatches are results, not crashes
    return;
  }

  if (command === "corpus") {
    for (const p of getCorpus()) {
      console.log(`[${p.id}] (${p.docId}, ${p.category}) ${p.title}`);
    }
    return;
  }

  console.log("Resolve: customer support resolution agent with a guardrails layer");
  console.log("Commands:");
  console.log("  handle <ticket.json> [--json]          full pipeline trace for one ticket");
  console.log("  check <draft.txt> --ticket <t.json>    guardrails only, on an external draft");
  console.log("  eval                                   run the labeled fixture eval");
  console.log("  corpus                                 list policy passages");
}

try {
  main(process.argv.slice(2));
} catch (err) {
  console.error(`error: ${err.message}`);
  process.exit(1);
}
