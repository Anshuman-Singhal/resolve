# resolve

A customer support resolution agent with a first-class guardrails layer.
Tickets in, routed resolutions out, and a separate safety module that can
veto any draft before it reaches a customer.

For the full internals (component map, a step by step run, the scoring
and grounding rules with their tradeoffs, extension points, and known
limits), see [DEEP-DIVE.md](DEEP-DIVE.md).

## Why this exists

Support agents fail in two distinct ways: they answer from the wrong
policy, or they answer fluently with facts no policy contains. Most demos
blur those together. Resolve separates them on purpose:

1. **A deterministic pipeline** (classify, retrieve, draft, route) that
   can be read, tested, and reproduced with no model and no network.
2. **A guardrails layer that is its own module** (`src/guardrails/`,
   with its own test file), built to sit in front of any draft source:
   the template drafter in this repo today, a live model tomorrow. It
   redacts PII, catches cases a bot must never handle alone, and checks
   every factual claim in a draft against the policy that was actually
   retrieved. When a claim is unsupported, it vetoes the draft and
   forces human review.

That separation is the forward deployed engineering point: at a customer
site, the safety layer has to be independently testable and able to
overrule the generation layer.

## How it works

For an invented retailer, Meridian Goods, with a fixture policy corpus
in `corpus/` (refund, shipping, warranty, billing, account, and
escalation policies, 26 passages with stable ids like `REF-01`):

- **Classify.** Weighted keyword and phrase scoring sorts a ticket into
  refund, shipping, warranty, billing, account, or other. The full score
  table travels with the result, so a wrong call is debuggable by
  reading numbers. (A duplicate charge is billing even when the customer
  says "refund the duplicate", and a test pins that down.)
- **Retrieve.** Term scoring (TF-IDF style, plus a category boost)
  ranks policy passages. Every result lists its matched terms: retrieval
  here is explainable, not a black box.
- **Draft.** The drafter sees only the retrieved passages, never the
  whole corpus. If the governing passage was not retrieved, its facts
  are not used, and the draft falls back to an honest, fact-free holding
  reply instead of reciting policy from memory.
- **Guardrails.** Three independent checks (details below).
- **Route.** Explicit rules decide auto-send, human review, or
  escalate, and every rule that fired is printed: amounts over $500
  escalate (per the escalation policy), $200 to $500 gets review,
  identity-sensitive account actions are never auto-sent, angry
  customers get human eyes, and the guardrails verdict is a floor the
  router can raise but never lower.

## The guardrails layer

`src/guardrails/` imports nothing from the pipeline. Three files, one
combiner, one dedicated test suite (`tests/guardrails.test.js`, 19 tests):

- **PII redaction** (`pii.js`). Emails, phone numbers, street addresses
  with ZIPs, and SSN-shaped numbers become typed placeholders. Card
  numbers are validated with the Luhn check before redaction, so order
  and tracking numbers survive and real cards are masked to their last
  four digits. Findings report type and count only, never raw values,
  so the findings themselves are safe to log. Redaction runs on the
  ticket before anything downstream sees it, and again on the draft.
- **Escalation and refusal rules** (`escalation.js`). Legal threats,
  chargebacks, safety reports, regulator mentions, and crisis language
  escalate immediately. Out-of-scope requests (look up another
  customer's data, skip verification) force human review. Every finding
  names the rule and the exact term that fired.
- **Policy grounding** (`grounding.js`). The veto. Each draft claim's
  factual atoms (numbers bound to units: "30 days" is not supported by
  "30 dollars") must appear in a retrieved passage, and the claim must
  actually cite a retrieved passage that contains them. Fabricated
  numbers block the draft outright; true-but-unanchored claims are
  flagged. Both force human review. Facts the customer stated
  themselves (their amount, their timeline) are exempt, tracked as a
  separate allowed set.

Try the veto directly:

```bash
node src/cli.js check examples/flawed-draft.txt --ticket examples/ticket-warranty.json
# The draft claims 36 month coverage, 1 day replacement, and a
# 90 percent refund. Grounding outcome: block (VETO).
```

## Run it

Requires Node 18 or newer. Zero dependencies, no API key, no network.

```bash
./demo.sh
```

The demo runs the test suite, handles a clean refund and a late
package, shows a guardrail trip (a legal threat with a card number in
the ticket: redacted, vetoed, escalated), checks a flawed external
draft, and finishes with the eval.

Or drive it yourself:

```bash
node src/cli.js handle examples/ticket-refund.json          # full trace for one ticket
node src/cli.js handle examples/ticket-legal.json --json     # same, as JSON
node src/cli.js check <draft.txt> --ticket <ticket.json>     # guardrails only
node src/cli.js eval                                         # labeled fixture eval
node src/cli.js corpus                                       # list the 26 policy passages
npm test                                                     # 41 tests
```

A ticket is a small JSON file: `{ id, subject, body, amountUsd, orderId }`.
See `examples/` for samples.

## Eval (fixture-based, measured)

23 labeled tickets in `eval/tickets.json`, each with an expected
category, route, and grounding outcome, authored from the corpus
policies with a note per case explaining the label. 19 cases run the
full pipeline; 4 carry a deliberately flawed external draft (a 45 day
refund window, 36 month warranty coverage, a guaranteed 1 day
replacement, and one true but uncited claim) to test the veto the way
it would be used against a model-written draft.

Measured on 2026-11-28 by `node src/cli.js eval`:

| Metric | Result |
|---|---|
| Classification accuracy | 100% (23/23) |
| Routing accuracy | 100% (23/23) |
| Grounding outcome accuracy | 100% (23/23) |
| Grounding pass rate | 82.6% (19 pass, 3 blocked, 1 flagged) |

Read these honestly: the labels and the system were authored in the
same repo, so perfect label agreement shows the rules execute as
designed on fixture data, not that this would score 100% on real
support traffic. The informative number is the pass rate split: the
pipeline's own drafts all pass grounding (they are built only from
retrieved passages), while the fabricated external drafts are exactly
the ones that get blocked. That contrast is the behavior the
guardrails layer exists to produce.

## Tech stack

- **Node.js standard library only.** ESM modules, `node:test` runner,
  zero dependencies, nothing to install.
- **Markdown as the corpus format.** Policies are documents a human can
  review in a pull request; the loader turns each `##` section into a
  citable passage.
- **Deterministic core.** No randomness, no clock in the pipeline, no
  network. Same ticket in, same trace out, verified by test.

## Project structure

```
resolve/
  corpus/            6 policy documents, 26 passages with stable ids
  src/
    text.js          tokenizing, sentence splitting, factual-atom extraction
    corpus.js        markdown corpus loader
    classify.js      deterministic category classifier (inspectable scores)
    retrieve.js      TF-IDF style passage retrieval with matched terms
    draft.js         drafts built only from retrieved passages
    route.js         explicit routing rules, every fired rule named
    pipeline.js      redact, classify, retrieve, draft, guardrails, route
    cli.js           handle, check, eval, corpus commands
    guardrails/      THE layer: independently testable, pipeline-agnostic
      pii.js         redaction (Luhn-validated cards, typed placeholders)
      escalation.js  legal, chargeback, safety, regulator, out-of-scope
      grounding.js   claim checking against retrieved policy, with veto
      index.js       combiner: one verdict, one forced-route floor
  eval/
    tickets.json     23 labeled cases with per-case rationale notes
    run-eval.js      runner and metric computation
  examples/          sample tickets, one guardrail trip, one flawed draft
  tests/             41 tests, including the dedicated guardrails suite
  demo.sh            one-command demo: tests, tickets, veto, eval
```

## What a recruiter should notice

The architecture, not the ticket volume. The guardrails module has no
import from the pipeline that uses it, its tests run against it in
isolation, and its verdict is a floor the router cannot talk its way
under. The drafter's core discipline (it may only use facts from
passages retrieval actually returned) is the pattern that makes
grounded generation auditable in production: when a draft is wrong,
you can point at the exact passage, the exact claim, and the exact
check that should have caught it. Everything is deterministic and
dependency-free, so the whole system can be reviewed, run, and
extended in one sitting.

## License

MIT. See LICENSE.
