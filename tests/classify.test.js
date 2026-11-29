// classify.test.js: one clear case per category, plus the tricky ones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyTicket } from "../src/classify.js";

const t = (subject, body) => classifyTicket({ subject, body }).category;

test("refund: change of mind return", () => {
  assert.equal(t("Refund please", "I changed my mind, I want to return it and get a refund"), "refund");
});

test("shipping: late package with tracking language", () => {
  assert.equal(t("Package late", "tracking has not moved, when will my delivery arrive"), "shipping");
});

test("warranty: stopped working", () => {
  assert.equal(t("Broken headphones", "they stopped working, is this under warranty"), "warranty");
});

test("billing: charged twice beats the word refund", () => {
  // The customer says "refund the duplicate", but a duplicate charge is
  // a billing case (BILL-01), and the classifier must agree.
  assert.equal(
    t("Charged twice", "I was charged twice, please refund the duplicate charge"),
    "billing",
  );
});

test("account: password reset", () => {
  assert.equal(t("Password help", "my password reset link expired, I cannot sign in"), "account");
});

test("other: no signal at all", () => {
  const r = classifyTicket({ subject: "Gift wrapping?", body: "Do you offer gift wrapping for birthdays?" });
  assert.equal(r.category, "other");
  assert.equal(r.confidence, 0);
});

test("classifier returns an inspectable score table", () => {
  const r = classifyTicket({ subject: "Refund", body: "I want a refund" });
  assert.ok(r.scores.refund > 0);
  assert.ok(Array.isArray(r.hits) && r.hits.includes("refund"));
});

test("classification is deterministic", () => {
  const ticket = { subject: "Invoice", body: "send me an invoice copy" };
  assert.deepEqual(classifyTicket(ticket), classifyTicket(ticket));
});
