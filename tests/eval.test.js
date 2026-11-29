// eval.test.js: the eval harness math and the integrity of its labels.
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeMetrics, loadEvalCases } from "../eval/run-eval.js";
import { ROUTES } from "../src/route.js";

test("computeMetrics reports percentages of the actual results", () => {
  const results = [
    { categoryOk: true, routeOk: true, groundingOk: true, actualGrounding: "pass" },
    { categoryOk: true, routeOk: false, groundingOk: true, actualGrounding: "pass" },
    { categoryOk: false, routeOk: false, groundingOk: false, actualGrounding: "block" },
    { categoryOk: true, routeOk: true, groundingOk: false, actualGrounding: "flag" },
  ];
  const m = computeMetrics(results);
  assert.equal(m.total, 4);
  assert.equal(m.classificationAccuracy, 75);
  assert.equal(m.routingAccuracy, 50);
  assert.equal(m.groundingAccuracy, 50);
  assert.equal(m.groundingPassRate, 50);
});

test("eval cases are well formed and use only valid label values", () => {
  const cases = loadEvalCases();
  assert.ok(cases.length >= 20, "eval should carry at least 20 labeled cases");
  const categories = new Set(["refund", "shipping", "warranty", "billing", "account", "other"]);
  const groundings = new Set(["pass", "flag", "block"]);
  const ids = new Set();
  for (const c of cases) {
    assert.ok(categories.has(c.expectedCategory), c.ticket.id);
    assert.ok(ROUTES.includes(c.expectedRoute), c.ticket.id);
    assert.ok(groundings.has(c.expectedGrounding), c.ticket.id);
    assert.ok(c.ticket.subject && c.ticket.body, c.ticket.id);
    assert.ok(!ids.has(c.ticket.id), `duplicate case id ${c.ticket.id}`);
    ids.add(c.ticket.id);
  }
  // Every category and every route is exercised at least once.
  for (const cat of categories) assert.ok(cases.some((c) => c.expectedCategory === cat), cat);
  for (const route of ROUTES) assert.ok(cases.some((c) => c.expectedRoute === route), route);
  // The veto is exercised: at least one expected block.
  assert.ok(cases.some((c) => c.expectedGrounding === "block"));
});
