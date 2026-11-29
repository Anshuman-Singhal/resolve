// retrieve.test.js: retrieval finds the governing policy, deterministically.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadCorpus } from "../src/corpus.js";
import { retrievePassages, retrievalConfident } from "../src/retrieve.js";

const corpus = loadCorpus();

test("corpus loads every policy document with stable passage ids", () => {
  assert.equal(corpus.length, 26);
  const ids = new Set(corpus.map((p) => p.id));
  for (const id of ["REF-01", "SHIP-01", "WARR-01", "BILL-01", "ACCT-01", "ESC-01"]) {
    assert.ok(ids.has(id), `missing passage ${id}`);
  }
  for (const p of corpus) assert.ok(p.docId && p.category && p.text.length > 20);
});

test("refund ticket retrieves the refund policy first", () => {
  const ticket = { subject: "Refund", body: "I want to return it within the window and get a refund" };
  const got = retrievePassages(ticket, "refund", corpus);
  assert.equal(got[0].category, "refund");
  assert.ok(got.some((p) => p.id === "REF-01"));
});

test("warranty ticket retrieves warranty passages", () => {
  const ticket = { subject: "Warranty claim", body: "the product has a defect and stopped working under warranty" };
  const got = retrievePassages(ticket, "warranty", corpus);
  assert.ok(got.some((p) => p.category === "warranty"));
  assert.ok(retrievalConfident(got, "warranty"));
});

test("retrieval is deterministic and explains itself", () => {
  const ticket = { subject: "Late package", body: "my package is late and tracking is stuck" };
  const a = retrievePassages(ticket, "shipping", corpus);
  const b = retrievePassages(ticket, "shipping", corpus);
  assert.deepEqual(a, b);
  assert.ok(a[0].matchedTerms.length > 0);
  assert.ok(a[0].score > 0);
});

test("gibberish retrieves nothing confidently", () => {
  const ticket = { subject: "Zebra", body: "zebra xylophone quasar jambalaya" };
  const got = retrievePassages(ticket, "other", corpus);
  assert.equal(retrievalConfident(got, "other"), false);
});
