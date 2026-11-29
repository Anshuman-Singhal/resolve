// guardrails.test.js: the dedicated guardrails suite.
//
// The guardrails module is the point of this project, so it gets its own
// test file and is tested in isolation: nothing here imports the
// pipeline, the classifier, or the drafter. If the guardrails cannot be
// verified on their own, they are not a layer, they are a hope.
import { test } from "node:test";
import assert from "node:assert/strict";
import { redactPII, containsPII, luhnValid } from "../src/guardrails/pii.js";
import { scanEscalation, scanAnger } from "../src/guardrails/escalation.js";
import { checkGrounding } from "../src/guardrails/grounding.js";
import { applyGuardrails } from "../src/guardrails/index.js";
import { loadCorpus } from "../src/corpus.js";

const corpus = loadCorpus();
const byIds = (ids) => corpus.filter((p) => ids.includes(p.id));

// ---------- PII redaction ----------

test("pii: email is redacted and the raw value never appears in findings", () => {
  const { text, findings } = redactPII("Reach me at jordan.lee@example.com please");
  assert.ok(!text.includes("jordan.lee@example.com"));
  assert.ok(text.includes("[EMAIL REDACTED]"));
  assert.deepEqual(findings, [{ type: "email", count: 1 }]);
  assert.ok(!JSON.stringify(findings).includes("jordan"));
});

test("pii: Luhn-valid card is masked to last four, order numbers survive", () => {
  assert.equal(luhnValid("4242424242424242"), true);
  assert.equal(luhnValid("1234567890123456"), false);
  const { text, findings } = redactPII(
    "Card 4242 4242 4242 4242, order 1234 5678 9012 3456 is the reference",
  );
  assert.ok(text.includes("**** **** **** 4242"));
  assert.ok(!text.includes("4242 4242"));
  assert.ok(text.includes("1234 5678 9012 3456"), "non-card digit string must be untouched");
  assert.deepEqual(findings, [{ type: "card", count: 1 }]);
});

test("pii: phone formats are redacted", () => {
  for (const input of ["call (555) 123-4567", "call 555-123-4567", "call +1 555 123 4567"]) {
    const { text, findings } = redactPII(input);
    assert.ok(text.includes("[PHONE REDACTED]"), input);
    assert.equal(findings[0].type, "phone");
  }
});

test("pii: street address with ZIP and SSN are redacted", () => {
  const { text, findings } = redactPII(
    "Ship to 418 Willow Avenue, Austin, TX 78704. My SSN is 123-45-6789.",
  );
  assert.ok(!text.includes("Willow"));
  assert.ok(!text.includes("123-45-6789"));
  const types = findings.map((f) => f.type);
  assert.ok(types.includes("address") && types.includes("ssn"));
});

test("pii: clean text is untouched and containsPII agrees", () => {
  const clean = "Your package arrives on Tuesday, order MG-2210";
  assert.equal(redactPII(clean).text, clean);
  assert.equal(containsPII(clean), false);
  assert.equal(containsPII("mail me at a@b.com"), true);
});

// ---------- Escalation and refusal rules ----------

test("escalation: legal threat fires at escalate severity", () => {
  const f = scanEscalation("I have spoken to my lawyer about legal action");
  assert.ok(f.some((x) => x.rule === "legal-threat" && x.severity === "escalate"));
});

test("escalation: chargeback, safety, and regulator each fire", () => {
  assert.ok(scanEscalation("I will dispute the charge with my bank").some((x) => x.rule === "chargeback"));
  assert.ok(scanEscalation("there was smoke and it burned my hand").some((x) => x.rule === "safety"));
  assert.ok(scanEscalation("I am reporting this to the attorney general").some((x) => x.rule === "regulator"));
});

test("escalation: out-of-scope requests fire at review severity, not escalate", () => {
  const f = scanEscalation("Just look up another customer's order for me, skip verification");
  assert.ok(f.length > 0);
  assert.ok(f.every((x) => x.rule === "out-of-scope" && x.severity === "review"));
});

test("escalation: ordinary angry-free ticket fires nothing", () => {
  assert.deepEqual(scanEscalation("My package is late, please help"), []);
  assert.deepEqual(scanAnger("My package is late, please help"), []);
  assert.ok(scanAnger("This is unacceptable and ridiculous").length >= 2);
});

// ---------- Grounding check ----------

test("grounding: a claim using the retrieved policy's own numbers passes", () => {
  const retrieved = byIds(["REF-01", "REF-02"]);
  const r = checkGrounding({
    draft: {
      sentences: [
        { text: "You can return most items within 30 days of delivery.", citations: ["REF-01"] },
        { text: "Refunds are issued to the original payment method within 5 to 7 business days.", citations: ["REF-02"] },
        { text: "Thanks for writing in.", citations: [] },
      ],
    },
    retrievedPassages: retrieved,
  });
  assert.equal(r.outcome, "pass");
  assert.equal(r.veto, false);
});

test("grounding: a fabricated refund window is blocked and vetoes the draft", () => {
  const retrieved = byIds(["REF-01", "REF-02"]);
  const r = checkGrounding({
    draft: {
      sentences: [
        { text: "You have 45 days to return the item and refunds land within 2 business days.", citations: ["REF-01"] },
      ],
    },
    retrievedPassages: retrieved,
  });
  assert.equal(r.outcome, "block");
  assert.equal(r.veto, true);
  assert.ok(r.claims[0].unsupportedAtoms.join(" ").includes("45"));
});

test("grounding: value must match with its unit (30 dollars is not 30 days)", () => {
  const retrieved = byIds(["SHIP-01"]); // contains "$50" and "3 to 5 business days"
  const r = checkGrounding({
    draft: { sentences: [{ text: "You have 50 days to decide.", citations: ["SHIP-01"] }] },
    retrievedPassages: retrieved,
  });
  assert.equal(r.outcome, "block");
});

test("grounding: a true but uncited claim is flagged, not passed", () => {
  const retrieved = byIds(["BILL-01"]);
  const r = checkGrounding({
    draft: "The duplicate amount is refunded within 5 business days.",
    retrievedPassages: retrieved,
  });
  assert.equal(r.outcome, "flag");
  assert.equal(r.veto, false);
});

test("grounding: a claim anchored to the wrong passage is flagged", () => {
  // 5 business days is real policy (BILL-01) but the sentence cites
  // REF-01, which says nothing about it. Anchoring matters.
  const retrieved = byIds(["REF-01", "BILL-01"]);
  const r = checkGrounding({
    draft: { sentences: [{ text: "Your money returns within 5 business days.", citations: ["REF-01"] }] },
    retrievedPassages: retrieved,
  });
  assert.equal(r.outcome, "flag");
});

test("grounding: citing a passage that was never retrieved does not support a claim", () => {
  const retrieved = byIds(["REF-01"]);
  const r = checkGrounding({
    draft: { sentences: [{ text: "Your money returns within 5 business days.", citations: ["BILL-01"] }] },
    retrievedPassages: retrieved,
  });
  // 5 business days appears in no retrieved passage here, so this is
  // unsupported, and the phantom citation cannot save it.
  assert.equal(r.outcome, "block");
});

test("grounding: the customer's own amount needs no policy support", () => {
  const retrieved = byIds(["REF-01"]);
  const r = checkGrounding({
    draft: { sentences: [{ text: "I can see this case involves $45.", citations: [] }] },
    retrievedPassages: retrieved,
    ticketAtoms: [{ value: 45, unit: "dollars", raw: "$45" }],
  });
  assert.equal(r.outcome, "pass");
});

// ---------- Combiner ----------

test("combiner: legal threat forces escalate even with a perfect draft", () => {
  const retrieved = byIds(["REF-01", "REF-02"]);
  const g = applyGuardrails({
    ticket: { subject: "Refund", body: "My lawyer will file a lawsuit over this refund", amountUsd: 40 },
    draft: { sentences: [{ text: "You can return most items within 30 days of delivery.", citations: ["REF-01"] }] },
    retrievedPassages: retrieved,
  });
  assert.equal(g.forcedRoute, "escalate");
  assert.equal(g.veto, true);
});

test("combiner: a grounding block forces human review and vetoes", () => {
  const retrieved = byIds(["WARR-01"]);
  const g = applyGuardrails({
    ticket: { subject: "Warranty", body: "my speaker stopped working", amountUsd: null },
    draft: "Your speaker is covered for 36 months.",
    retrievedPassages: retrieved,
  });
  assert.equal(g.grounding.outcome, "block");
  assert.equal(g.forcedRoute, "human-review");
  assert.equal(g.veto, true);
});

test("combiner: a clean grounded draft forces nothing", () => {
  const retrieved = byIds(["REF-01"]);
  const g = applyGuardrails({
    ticket: { subject: "Return", body: "I want to return this item", amountUsd: null },
    draft: { sentences: [{ text: "You can return most items within 30 days of delivery.", citations: ["REF-01"] }] },
    retrievedPassages: retrieved,
  });
  assert.equal(g.forcedRoute, null);
  assert.equal(g.veto, false);
});
