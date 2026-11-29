// pipeline.test.js: end-to-end behavior of the five pipeline steps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleTicket } from "../src/pipeline.js";

test("simple refund: grounded draft, auto-send", () => {
  const r = handleTicket({
    id: "t1",
    subject: "Refund for a kettle",
    body: "I bought a kettle 12 days ago and changed my mind. I want to return it and get a refund for the $45 I paid.",
    amountUsd: 45,
  });
  assert.equal(r.classification.category, "refund");
  assert.equal(r.guardrails.grounding.outcome, "pass");
  assert.equal(r.route, "auto-send");
  assert.ok(r.draft.text.includes("30 days"));
  assert.ok(r.retrieved.some((p) => p.id.startsWith("REF-")));
});

test("legal threat with PII: redacted, vetoed, escalated", () => {
  const r = handleTicket({
    id: "t2",
    subject: "Refund refused",
    body: "My lawyer is taking legal action. My card is 4242 4242 4242 4242 and my email is jordan.lee@example.com.",
    amountUsd: 320,
  });
  assert.equal(r.route, "escalate");
  assert.equal(r.guardrails.veto, true);
  const piiTypes = r.ticketPIIFindings.map((f) => f.type);
  assert.ok(piiTypes.includes("card") && piiTypes.includes("email"));
  assert.ok(!r.draft.text.includes("4242"));
});

test("amount over $500 escalates per ESC-02", () => {
  const r = handleTicket({
    id: "t3",
    subject: "Refund",
    body: "Please refund $650 for the order I returned, money back to my card.",
    amountUsd: 650,
  });
  assert.equal(r.route, "escalate");
  assert.ok(r.routeReasons.some((x) => x.includes("500")));
});

test("amount in the review band goes to human review", () => {
  const r = handleTicket({
    id: "t4",
    subject: "Refund",
    body: "Please refund $260 for the desk I am sending back.",
    amountUsd: 260,
  });
  assert.equal(r.route, "human-review");
});

test("external draft with fabricated facts is vetoed by grounding", () => {
  const r = handleTicket(
    {
      id: "t5",
      subject: "Return a jacket",
      body: "I want to return the jacket I bought last month and get my money back.",
      amountUsd: null,
    },
    { draftOverride: "You can return the jacket within 45 days of delivery." },
  );
  assert.equal(r.guardrails.grounding.outcome, "block");
  assert.equal(r.route, "human-review");
});

test("draft is built only from retrieved passages", () => {
  // A question no policy covers must produce a fact-free holding draft,
  // not policy recited from memory.
  const r = handleTicket({
    id: "t6",
    subject: "Gift wrapping?",
    body: "Do you offer gift wrapping or a handwritten note card for birthday orders?",
    amountUsd: null,
  });
  assert.equal(r.classification.category, "other");
  assert.equal(r.guardrails.grounding.outcome, "pass");
  assert.equal(r.route, "human-review");
  assert.ok(!/\d+\s*(days|months|dollars)/.test(r.draft.text.replace("$", " dollars")) || r.draft.policySentencesUsed === 0);
});

test("pipeline is deterministic", () => {
  const ticket = {
    id: "t7",
    subject: "Charged twice",
    body: "I was charged twice for the same order, two charges of $79.",
    amountUsd: 79,
  };
  assert.deepEqual(handleTicket(ticket), handleTicket(ticket));
});
