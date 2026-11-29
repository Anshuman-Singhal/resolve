// run-eval.js: fixture eval runner.
//
// Loads eval/tickets.json (labeled tickets: expected category, expected
// route, expected grounding outcome), runs the real pipeline on each,
// and reports the metrics as actually measured. Mismatches are printed
// per case with the label and the actual result: a missed label is a
// finding about the system, reported, not hidden.
//
// Three cases carry a draftOverride: a candidate draft written the way
// a careless model might write one. The guardrails layer is draft
// source agnostic, so those cases test the grounding veto against
// external drafts, while the other cases test the pipeline end to end.

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { handleTicket } from "../src/pipeline.js";

const EVAL_FILE = join(dirname(fileURLToPath(import.meta.url)), "tickets.json");

export function loadEvalCases(file = EVAL_FILE) {
  return JSON.parse(readFileSync(file, "utf8")).cases;
}

// Pure metric math, unit tested in tests/eval.test.js.
export function computeMetrics(results) {
  const total = results.length;
  const pct = (n) => (total === 0 ? 0 : Number(((n / total) * 100).toFixed(1)));
  return {
    total,
    classificationAccuracy: pct(results.filter((r) => r.categoryOk).length),
    routingAccuracy: pct(results.filter((r) => r.routeOk).length),
    groundingAccuracy: pct(results.filter((r) => r.groundingOk).length),
    groundingPassRate: pct(results.filter((r) => r.actualGrounding === "pass").length),
  };
}

export function runEval(cases = loadEvalCases()) {
  const results = cases.map((c) => {
    const out = handleTicket(c.ticket, { draftOverride: c.draftOverride || null });
    return {
      id: c.ticket.id,
      expectedCategory: c.expectedCategory,
      actualCategory: out.classification.category,
      categoryOk: out.classification.category === c.expectedCategory,
      expectedRoute: c.expectedRoute,
      actualRoute: out.route,
      routeOk: out.route === c.expectedRoute,
      expectedGrounding: c.expectedGrounding,
      actualGrounding: out.guardrails.grounding.outcome,
      groundingOk: out.guardrails.grounding.outcome === c.expectedGrounding,
      override: Boolean(c.draftOverride),
    };
  });
  const metrics = computeMetrics(results);
  const failures = results.filter((r) => !(r.categoryOk && r.routeOk && r.groundingOk)).length;

  const lines = [];
  lines.push("Resolve fixture eval (labeled tickets, deterministic pipeline)");
  lines.push("");
  for (const r of results) {
    const mark = (ok) => (ok ? "ok  " : "MISS");
    lines.push(
      `${r.id}${r.override ? " [draft override]" : ""}\n` +
        `  category  ${mark(r.categoryOk)} expected ${r.expectedCategory}, got ${r.actualCategory}\n` +
        `  route     ${mark(r.routeOk)} expected ${r.expectedRoute}, got ${r.actualRoute}\n` +
        `  grounding ${mark(r.groundingOk)} expected ${r.expectedGrounding}, got ${r.actualGrounding}`,
    );
  }
  lines.push("");
  lines.push(`Cases: ${metrics.total}`);
  lines.push(`Classification accuracy: ${metrics.classificationAccuracy}%`);
  lines.push(`Routing accuracy: ${metrics.routingAccuracy}%`);
  lines.push(`Grounding outcome accuracy: ${metrics.groundingAccuracy}%`);
  lines.push(`Grounding pass rate: ${metrics.groundingPassRate}% (share of drafts that passed grounding)`);
  lines.push(`Cases matching all three labels: ${metrics.total - failures}/${metrics.total}`);

  return { results, metrics, failures, text: lines.join("\n") };
}

// Allow running directly: node eval/run-eval.js
if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(runEval().text);
}
