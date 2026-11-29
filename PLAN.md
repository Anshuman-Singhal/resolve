# Resolve: PLAN.md

Project: Resolve, a customer support resolution agent with a first-class guardrails layer
Owner: Anshuman Singhal
Date: 2026-11-28
Status: Build plan. Code follows this plan in the same folder.

---

## 1. Overview

### 1.1 One-line description

Resolve takes an incoming support ticket for an invented retailer (Meridian Goods), classifies it, retrieves the governing policy passages from a fixture help-center corpus, drafts a resolution grounded only in those passages, runs the draft through a separate guardrails layer, and routes the ticket to auto-send, human review, or escalation by explicit rules.

### 1.2 The problem it demonstrates

Support agents fail in two distinct ways: they answer from the wrong policy, or they answer fluently with facts no policy contains. Most demos blur those together. Resolve separates them:

1. A deterministic pipeline (classify, retrieve, draft, route) that can be read, tested, and reproduced with no model and no network.
2. A guardrails layer that is its own module with its own tests, designed to sit in front of any draft source (this template drafter today, a live model tomorrow) and veto drafts that leak PII, mishandle threats, or assert unsupported policy facts.

That separation is the forward deployed engineering point: at a customer site, the safety layer has to be independently testable and able to overrule the generation layer.

### 1.3 Goals

- G1. Zero dependencies, zero API keys, zero network. Node.js standard library only, `node:test` for tests.
- G2. A readable fixture corpus of policy documents with stable passage ids, so every retrieval result and every draft claim can cite a passage a reader can open.
- G3. Deterministic pipeline: same ticket in, same classification, retrieval, draft, guardrail result, and route out.
- G4. Guardrails as a distinct module (`src/guardrails/`) with a dedicated test file (`tests/guardrails.test.js`), covering PII redaction, escalation and refusal rules, and a policy-grounding check that can veto a draft and force human review.
- G5. An honest fixture-based eval: labeled tickets with expected category, expected route, and expected grounding outcome; the runner reports classification accuracy, routing accuracy, and grounding pass rate as actually measured.
- G6. CLI-first: `handle` shows the full trace for one ticket, `check` runs guardrails on an externally written draft, `eval` runs the labeled set, `corpus` lists the passages.

### 1.4 Non-goals

- No live model mode. The drafter is template and passage driven by design; a half-live mode would weaken the determinism claim. The guardrails module is the seam where a model draft would enter.
- No real customer data. Every ticket, name, and policy is invented fixture content.
- No ticketing-system integration, no sending of real email. "Auto-send" is a routing decision label in the trace, not a network action.
- No embeddings or vector store. Retrieval is transparent term scoring, which is enough at corpus scale and keeps every score explainable.

---

## 2. Architecture

```
  ticket (JSON file)
       |
       v
  +------------------+     +---------------------------+
  | pipeline.js      |---->| corpus/ (markdown docs)   |
  | 1. classify      |     | passages with stable ids  |
  | 2. retrieve      |     +---------------------------+
  | 3. draft         |
  | 4. guardrails    |     +---------------------------+
  | 5. route         |---->| src/guardrails/           |
  +------------------+     |  pii.js        redaction  |
       |                   |  escalation.js triggers   |
       v                   |  grounding.js  claim check|
  route decision           |  index.js      combined   |
  auto-send | review |     +---------------------------+
  escalate
```

Components:

| Component | File | Responsibility |
|---|---|---|
| Text utilities | `src/text.js` | Tokenizing, stopwords, sentence splitting, number and duration extraction. Shared by retrieval and grounding so both see text the same way. |
| Corpus loader | `src/corpus.js` | Parse `corpus/*.md` into passages: one passage per `##` section, id taken from the heading, plus title, category, and body text. |
| Classifier | `src/classify.js` | Keyword and phrase scoring per category (refund, shipping, warranty, billing, account, other). Returns category, confidence, and the full score table so decisions are inspectable. |
| Retriever | `src/retrieve.js` | Term scoring over passages (term frequency with an inverse document frequency weight, category boost when the passage category matches the ticket category). Returns ranked passages with scores and matched terms. |
| Drafter | `src/draft.js` | Builds a draft only from retrieved passages. A helper looks up facts by passage id inside the retrieved set; if a passage was not retrieved, its facts are not used. Every draft sentence that states a policy fact carries the passage ids it came from. |
| Router | `src/route.js` | Pure rule function over (category, amount, sentiment, retrieval confidence, guardrail result). Returns auto-send, human-review, or escalate with the list of rules that fired. |
| Guardrails | `src/guardrails/` | See Section 3. Independently importable, no dependency on the pipeline. |
| Pipeline | `src/pipeline.js` | Orchestrates the five steps, redacts the ticket before anything is logged or echoed, and returns one result object the CLI renders. |
| CLI | `src/cli.js` | `handle`, `check`, `eval`, `corpus` commands, plain text trace plus `--json`. |
| Eval runner | `eval/run-eval.js` | Loads `eval/tickets.json`, runs the pipeline per case, compares category, route, and grounding outcome to labels, prints measured metrics. |

## 3. Guardrails module (the point of the project)

`src/guardrails/` has three focused files and one combiner. Each is separately testable and has no knowledge of the drafter.

### 3.1 PII redaction (`pii.js`)

- Detects and redacts: email addresses, phone numbers (US formats, with or without separators), payment card numbers (13 to 19 digits, validated with the Luhn check so order numbers and tracking numbers are not destroyed), US street addresses with ZIP codes, and SSN-shaped numbers.
- Card redaction keeps only the last four digits in a masked form (`**** **** **** 4242`); everything else becomes a typed placeholder such as `[EMAIL REDACTED]`.
- Returns the redacted text plus a findings list (type, count) that never contains the raw value, so findings are safe to log.
- Applied in two places: to the incoming ticket before the pipeline echoes or logs any of it, and to the outgoing draft before routing.

### 3.2 Escalation and refusal rules (`escalation.js`)

Scans ticket text (and draft text) for trigger groups, each returning a named finding:

- `legal-threat`: lawyer, sue, court, attorney, legal action, small claims.
- `chargeback`: chargeback, dispute the charge with my bank, reverse the charge.
- `safety`: injury, burned, smoke, fire, exploded, electric shock, hospital.
- `regulator`: FTC, attorney general, Better Business Bureau, consumer protection, regulator.
- `self-harm-adjacent` or crisis language: routed to escalate with a fixed safe-completion note, never auto-answered.
- `out-of-scope`: requests the agent must refuse to fulfil as written (for example, asking for another customer's data, asking staff to bypass identity verification, demanding an employee be fired). These force human review with a refusal note in the draft trace rather than compliance.

Any escalation finding forces route `escalate` regardless of every other signal. Out-of-scope forces at least `human-review`.

### 3.3 Policy-grounding check (`grounding.js`)

The veto. Input: draft sentences with their cited passage ids, plus the retrieved passage texts. The checker does not trust the drafter's citations; it re-derives support:

1. Split the draft into claims (sentences).
2. For each claim, extract factual atoms: numbers with units (days, business days, months, dollars, percents, hours, minutes), and policy terms (for example "original payment method", "restocking fee", "limited warranty").
3. A claim is `supported` when every numeric atom appears in at least one retrieved passage (numbers are compared by value and unit, so "30 days" is not supported by "30 dollars"), and at least one cited passage was actually retrieved.
4. A claim with a numeric atom found nowhere in the retrieved set is `unsupported`. One or more unsupported claims makes the grounding outcome `block`: the draft is vetoed and the router must return at least `human-review`.
5. A claim whose numbers are supported but which cites no passage, or whose policy terms appear in no retrieved passage, is `flagged`: outcome `flag`, which also forces human review but is reported separately from a block.
6. Claims with no factual atoms (greetings, apologies, next-step language with no numbers) are `non-factual` and do not affect the outcome.
7. Ticket-sourced facts are exempt when the atom comes from the ticket itself (a refund amount the customer stated, an order total): the pipeline passes the ticket's own numbers as an allowed set, clearly separated from policy support.

Outcome values: `pass`, `flag`, `block`. The eval labels use the same three values.

### 3.4 Combiner (`index.js`)

`applyGuardrails({ ticketText, draft, retrievedPassages, ticketFacts })` returns:

```json
{
  "pii": { "findings": [{ "type": "email", "count": 1 }], "redactedDraft": "string" },
  "escalation": { "findings": [{ "rule": "legal-threat", "term": "lawyer" }] },
  "grounding": { "outcome": "pass | flag | block", "claims": [{ "text": "string", "status": "supported | flagged | unsupported | non-factual", "unsupportedAtoms": ["string"] }] },
  "veto": "boolean, true when grounding blocks or an escalation rule fires",
  "forcedRoute": "escalate | human-review | null"
}
```

## 4. Data fixtures

### 4.1 Corpus (`corpus/`)

One markdown file per policy area for Meridian Goods, an invented home and electronics retailer. Each file has a document id header and `##` sections; each section heading carries a stable passage id.

| File | Doc id | Covers |
|---|---|---|
| `refund-policy.md` | POL-REFUND | 30 day return window, 5 to 7 business day refund processing, original payment method, final sale and digital exceptions, no restocking fee |
| `shipping-policy.md` | POL-SHIP | Standard 3 to 5 business days, free standard shipping over $50, express 1 to 2 business days for $12, delay handling, address changes |
| `warranty-policy.md` | POL-WARR | 12 month limited warranty, defects covered, accidental damage excluded, repair or replacement within 10 business days, registration extends to 24 months |
| `billing-policy.md` | POL-BILL | Duplicate charge refunds within 5 business days, price adjustments within 14 days, invoice copies, subscription cancellation |
| `account-policy.md` | POL-ACCT | Password reset links expire in 60 minutes, email change verification, account closure and data export, two-factor help |
| `escalation-policy.md` | POL-ESC | Supervisor review within 1 business day, amounts over $500, legal and chargeback handling, safety reports |

### 4.2 Tickets

Ticket JSON shape:

```json
{
  "id": "string",
  "subject": "string",
  "body": "string",
  "amountUsd": "number or null, the money at stake when the ticket states it",
  "orderId": "string or null"
}
```

Examples live in `examples/` (including one legal-threat ticket with a card number in the body, which trips PII redaction and escalation). Eval tickets live in `eval/tickets.json` with labels added (Section 5).

## 5. Eval design

- Set: about 20 labeled tickets in `eval/tickets.json`, spanning all six categories and all three routes.
- Each case: `{ ticket, expectedCategory, expectedRoute, expectedGrounding, notes }`. Labels are authored from the corpus and routing rules before running, and `notes` records why.
- Grounding block cases: three cases carry a `draftOverride`, a candidate draft written the way a careless model might write it (a 45 day refund window, a lifetime warranty, guaranteed overnight delivery). The guardrails layer is draft-source agnostic by design, so the eval runs those drafts through grounding exactly as it would a model draft. The generated-draft cases test the pipeline; the override cases test the veto. The README states this split plainly.
- Metrics reported, as measured: classification accuracy, routing accuracy, grounding outcome accuracy, and grounding pass rate (share of cases whose grounding outcome is `pass`). No other numbers are claimed, and the README labels all of them fixture-based with the case count.
- The runner exits non-zero if any metric computation itself errors, but reports mismatches as results, not crashes: a missed label is a finding, not a failure of the harness.

## 6. Routing rules (implemented in `src/route.js`)

Evaluated in order; the first matching tier wins, and every rule that fires is recorded:

1. `escalate` when: any guardrail escalation finding; grounding outcome is `block` combined with a legal, chargeback, or safety finding; amount over $500; safety or legal category signals from the classifier notes.
2. `human-review` when: grounding outcome is `flag` or `block`; out-of-scope finding; amount from $200 to $500; angry sentiment (threat or profanity keywords without escalation triggers); retrieval confidence low (top passage score below threshold or no passage from the ticket's category retrieved); account category involving email change or account closure (identity-sensitive actions are never auto-sent).
3. `auto-send` otherwise: grounded draft, no findings, amount under $200, retrieval confident.

## 7. File layout

```
resolve/
  PLAN.md            this file, with build log appended at the end
  README.md
  LICENSE
  .gitignore
  package.json       name, scripts (test, demo, eval), zero dependencies
  demo.sh            tests, sample tickets, guardrail trip, flawed draft check, eval
  corpus/            6 policy markdown files
  src/
    text.js  corpus.js  classify.js  retrieve.js  draft.js  route.js
    pipeline.js  cli.js
    guardrails/
      pii.js  escalation.js  grounding.js  index.js
  eval/
    tickets.json     labeled cases
    run-eval.js      runner and metrics
  examples/          sample tickets and one flawed draft
  tests/
    classify.test.js  retrieve.test.js  pipeline.test.js
    guardrails.test.js   dedicated guardrails suite (PII, escalation, grounding, veto)
    eval.test.js         metrics math on a toy set
```

## 8. Build order

1. This plan.
2. Corpus files.
3. Text utilities, corpus loader, classifier, retriever (with tests as they land).
4. Guardrails module and its dedicated tests.
5. Drafter, router, pipeline, CLI.
6. Eval fixtures and runner; run, fix the system where labels expose real bugs, record measured numbers.
7. README with measured numbers, demo.sh, final full run (tests plus demo), build log entry below.

---

## Build Log

### 2026-11-28: Built as planned, with two recorded deviations

Built the full plan: corpus (6 documents, 26 passages), deterministic classifier, TF-IDF style retriever, passage-bound drafting, explicit router, the standalone guardrails module (PII, escalation, grounding, combiner), CLI (`handle`, `check`, `eval`, `corpus`), eval harness, 41 tests, demo.sh, README. Tests pass 41/41 and demo.sh runs clean end to end.

Deviations and fixes worth recording:

1. Corpus count is 26 passages, not the rounder number assumed in early test drafts (5 refund, 5 shipping, 4 each for warranty, billing, account, escalation). A test asserting 24 caught this; the test was corrected to the real count, not the corpus trimmed.
2. First eval run scored 20/23. All three misses were shipping cases blocked by grounding on the sentence "Express shipping takes 1 to 2 business days and costs $12 per order." Root cause: the corpus writes amounts as words ("12 dollars") while drafts use symbols ("$12"), and the factual-atom extractor only recognized the symbol form, so a true claim read as unsupported. Fix was in `src/text.js`: "N dollars" now extracts as the same dollars atom as "$N". No labels were changed. After the fix: 23/23.
3. Eval headline numbers as measured (fixture-based, labels authored in-repo, see the honesty note in the README): classification accuracy 100% (23/23), routing accuracy 100% (23/23), grounding outcome accuracy 100% (23/23), grounding pass rate 82.6% (19 pass, 3 blocked, 1 flagged). The three blocks and the one flag are exactly the four external-draft override cases, which is the designed behavior.

Left open, deliberately: no live model mode (per non-goals; the guardrails `check` command is the seam where a model draft would enter), and no GitHub publication, which the coordinator handles after review.
