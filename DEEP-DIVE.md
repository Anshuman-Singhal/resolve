# Resolve: deep dive

This file explains how Resolve works under the README summary. It is
written from the code in `src/`, `eval/`, and `corpus/`. If this file
and the code disagree, the code is right.

For the short version, start with the README. This file is for reading
the system closely: what each file does, how a ticket moves through
the pipeline, why the scoring and checking rules are shaped the way
they are, and where the limits are.

## What the system is

Resolve handles one support ticket at a time for an invented retailer,
Meridian Goods. A ticket is a small JSON object:

```json
{ "id": "demo-refund", "subject": "...", "body": "...", "amountUsd": 45, "orderId": "MG-1001" }
```

`amountUsd` and `orderId` can be null. Only `subject` or `body` is
required by the CLI loader; the rest of the pipeline treats missing
fields as empty.

For each ticket the system produces one result object with six parts:
what PII was found in the ticket, the classification, the retrieved
policy passages, the draft reply, the guardrails verdict, and the
route (`auto-send`, `human-review`, or `escalate`) with the reasons
that produced it. Nothing is sent anywhere. `auto-send` is a label on
the result, not a network call.

Two ideas shape the whole design, and most choices below follow from
them:

1. The pipeline is deterministic. No model, no network, no randomness,
   no clock. The same ticket and the same corpus produce the same
   result object, and a test checks that directly by running
   `handleTicket` twice and comparing with `deepEqual`.
2. The guardrails layer in `src/guardrails/` is separate from the
   pipeline. It imports nothing from `classify.js`, `retrieve.js`, or
   `draft.js`. Its only shared dependency is `src/text.js`, used for
   atom extraction in the grounding checker and in the combiner.
   Because of that, it can check
   a draft from any source: the template drafter in this repo, or a
   plain text file passed to the `check` command.

## Component map

### Pipeline files (`src/`)

| File | What it owns |
|---|---|
| `text.js` | Tokenizing, the stopword list, sentence splitting, factual atom extraction, and the fixed policy term list. Shared on purpose so retrieval and grounding parse numbers the same way. |
| `corpus.js` | Loading `corpus/*.md` into passages. Also exports `parseDocument` and `passageById`. |
| `classify.js` | The category signal tables and `classifyTicket`. Returns the winning category plus the full score table and the winning hits. |
| `retrieve.js` | Term scoring over passages, `retrievePassages`, the threshold and boost constants, and `retrievalConfident`. |
| `draft.js` | The per category drafting plans (`PLANS`) and `buildDraft`. Builds sentences only from passages that were retrieved. |
| `route.js` | `routeTicket`, a pure function. Takes category, amount, retrieval confidence, and the guardrails result, returns a route and a list of reasons. |
| `pipeline.js` | `handleTicket` and `getCorpus`. Runs the steps in order and assembles the result object the CLI prints. Holds the one piece of cached state in the system, the loaded corpus. |
| `cli.js` | The four commands: `handle`, `check`, `eval`, `corpus`. Owns file loading, text rendering, and the `--json` flag. |

### Guardrails files (`src/guardrails/`)

| File | What it owns |
|---|---|
| `pii.js` | `redactPII`, `containsPII`, and `luhnValid`. Pattern list for email, SSN, card, phone, street address, and ZIP+4. |
| `escalation.js` | `ESCALATION_RULES`, `ANGER_TERMS`, `scanEscalation`, and `scanAnger`. Substring scans with named rules. |
| `grounding.js` | `normalizeDraft` and `checkGrounding`. The per claim support check and the `pass` / `flag` / `block` outcome. |
| `index.js` | `applyGuardrails`, the only guardrails function the pipeline calls. Runs the three checks, builds the ticket facts set, and computes `veto` and `forcedRoute`. Re-exports the individual functions for tests. |

### Data and harness files

| Path | What it is |
|---|---|
| `corpus/*.md` | Six policy documents. The source of truth for every policy fact a draft may state. |
| `eval/tickets.json` | 23 labeled cases, each with a ticket, three expected labels, and a `notes` field explaining the label. Four cases carry a `draftOverride` string. |
| `eval/run-eval.js` | `loadEvalCases`, `computeMetrics`, and `runEval`. Runs the real pipeline per case and compares labels. |
| `examples/` | Four sample tickets and `flawed-draft.txt`, the external draft used to show the veto. |
| `tests/` | Five test files, 41 tests. Counts by file are in the testing section below. |
| `demo.sh` | Runs the tests, three handled tickets, the legal ticket, the veto check, and the eval, in that order. |

## The corpus format

The loader in `corpus.js` defines the format, not the other way round.
Each markdown file needs:

- A document header line matching `# POL-XXX: Title`. The id is
  captured from that line and stored as `docId` on every passage in
  the file.
- A line containing `Category: refund.` (or shipping, warranty,
  billing, account, other) before the first section. The category is
  read once per file and applied to all its passages.
- One passage per `##` section, with a heading matching
  `## REF-01 Return window`. The first token is the passage id, the
  rest is the title. Body lines under the heading are joined with
  spaces into the passage `text`.

Files are read in sorted filename order. The current corpus has 26
passages: 5 refund, 5 shipping, and 4 each for warranty, billing,
account, and escalation. The escalation document uses category
`other`, which matters for retrieval confidence (see below). Passage
ids are stable by convention: nothing in the code renumbers them, and
draft plans and tests refer to them by id.

## A full run, step by step

`handleTicket` in `pipeline.js` is the whole flow. The `handle`
command loads a ticket file and calls it once.

### Step 1: redact the ticket first

The subject and body are concatenated and passed to `redactPII`, and
each field is also redacted on its own to build `safeTicket`.
Classification and retrieval run on `safeTicket`, not the raw ticket.
The reason is narrow: a card number or email in the body should not
add tokens to scoring, and nothing downstream should ever see the raw
values. The findings from this first pass (type and count only) are
kept on the result as `ticketPIIFindings`.

One detail worth knowing: `handleTicket` later passes the original
ticket, not `safeTicket`, to `applyGuardrails` and `routeTicket`.
That is deliberate for routing, since the money tiers read the
original `amountUsd` field, and `applyGuardrails` does its own
redaction pass for its findings. The draft is built from `safeTicket`.

### Step 2: classify

`classifyTicket` lowercases subject plus body and checks every phrase
in `CATEGORY_SIGNALS` as a substring. Each hit adds its weight to that
category. Weights run from 1 to 4. Multi word phrases get the higher
weights because they are less ambiguous: `charged twice`,
`duplicate charge`, and `double charged` are worth 4 in billing, while
`charged` alone is worth 2 and `tax` is worth 1.

The winner is the highest score. Ties are broken by a fixed priority
order: billing, refund, warranty, account, shipping, other. The code
walks that order and only replaces the winner on a strictly greater
score, so the earliest category in the list wins any tie. If every
score is 0, the category is `other`.

Confidence is the winning score divided by the sum of all category
scores, rounded to two decimals, or 0 when there was no signal. It is
a share of signal, not a probability. The result also carries the
full `scores` object and the phrases that hit for the winning
category, which is what the CLI prints after the category name.

The tradeoff is plain: substring tables are easy to read and debug,
and they miss paraphrase. A ticket that says "money taken two times"
without any listed phrase scores low or lands in `other`. One test
pins the case the tables were tuned for: a duplicate charge is
billing even when the customer writes "refund the duplicate", because
the billing phrases for that wording outweigh the refund hits.

### Step 3: retrieve

`retrievePassages` scores every passage against the ticket and
returns the top 4 with a score above 0.

- Query tokens are the distinct content tokens of subject plus body:
  `contentTokens` tokenizes (lowercase, punctuation stripped) and
  removes the stopword list from `text.js`.
- Document frequency is counted over title plus body text for all 26
  passages. The inverse document frequency for a term is
  `log(1 + N / (1 + df)) + 0.1`, where `N` is 26. The `+ 0.1` keeps
  even a term that appears everywhere worth a small amount.
- A passage gains `(1 + log(tf)) * idf` for each query term it
  contains, where `tf` is the term count in that passage. The log
  dampens repetition, so a passage that says "refund" six times does
  not score six times a passage that says it once.
- Title matches get a second addition of `0.75 * idf` per term.
- If the passage category equals the ticket category and the score is
  already above 0, a flat boost of 1.5 (`CATEGORY_BOOST`) is added.
  The boost cannot create a match from nothing; it only reorders
  passages that already share a term.
- Results sort by score descending, then by passage id ascending, so
  equal scores still order deterministically.

Each result carries `matchedTerms`, the query terms found in that
passage. That list is the explanation for the ranking, and the CLI
prints it.

`retrievalConfident` then decides whether retrieval was good enough
to ground an auto-sent reply. It returns true only when the top score
is at least 1.2 (`RETRIEVAL_THRESHOLD`) and at least one retrieved
passage is in the ticket category or in category `other`. The `other`
clause exists because the escalation policy is filed under `other`
and governs tickets of any category. If this returns false, the
router forces human review.

Term scoring was chosen over embeddings for two reasons: at 26
passages the ranking is easy to get right with terms alone, and every
score can be explained with the matched term list. The cost is that
synonyms do not match. "Parcel" does not retrieve a passage that only
says "package" unless other terms overlap.

### Step 4: draft

`buildDraft` receives only the retrieved passages, indexed by id. It
never receives the corpus.

Drafting plans live in `PLANS`, one ordered list per category. Each
entry names a passage id and a `write` function returning one
customer facing sentence that restates that passage closely, reusing
its numbers. The builder walks the plan in order, skips any entry
whose passage was not retrieved, and stops after 3 policy sentences.

The full draft shape is:

1. A fixed opening: "Thanks for contacting Meridian Goods support."
2. If `amountUsd` is not null, an amount echo sentence, for example
   "I can see this case involves $45." This repeats a ticket fact,
   not a policy fact, and grounding treats it through the ticket
   atoms path described below.
3. Up to 3 policy sentences, each with `citations: [passageId]`.
4. If no plan entry matched a retrieved passage, a holding sentence
   instead: "A support specialist will review your case and follow
   up with the next steps." It states no policy fact.
5. A fixed closing sentence.

Drafts keep citations per sentence, as `{ text, citations }` objects,
rather than as one block of text. That structure is what lets the
grounding checker test each claim against the passages that claim
says it rests on. The plain text form is the sentences joined with
spaces.

The plan order encodes a writing choice, not a retrieval choice. For
refund, the window (REF-01) comes before processing time (REF-02),
fees (REF-03), damaged item handling (REF-05), and exceptions
(REF-04) last. If retrieval returns only REF-04, the draft is just
the exception sentence plus opening and closing. Short and odd, but
honest about what was retrieved.

An override path exists for testing the veto. `handleTicket` accepts
`draftOverride`, a plain string. When set, no draft is built; the
string is passed to the guardrails as the draft, marked
`override: true` on the result. The eval uses this for its four
external draft cases, and the pipeline tests use it too.

### Step 5: guardrails

`applyGuardrails` runs three checks and merges them. It takes the
ticket, the draft (object with sentences, or a plain string), and
the retrieved passages.

First it builds the ticket facts set: `extractAtoms` over the ticket
subject plus body, plus one dollars atom from `amountUsd` when
present. These atoms are passed to the grounding checker as allowed
without policy support.

Then the three checks:

**PII (`pii.js`).** `redactPII` is run on the ticket text and on the
draft text. Patterns apply in a fixed order: email, SSN, card, phone,
street address, ZIP+4. Order matters for the card pattern, covered
below. The draft text that lands on the result object is the redacted
draft text, so the version a reader sees in the trace has already
been cleaned. Findings are `[{ type, count }]` sorted by type. Raw
values never appear in findings.

**Escalation (`escalation.js`).** `scanEscalation` lowercases the
ticket text and substring matches six rule groups: `legal-threat`,
`chargeback`, `safety`, `regulator`, and `crisis` at severity
`escalate`, and `out-of-scope` at severity `review`. Each finding is
`{ rule, severity, term }` with the exact term that matched.
`scanAnger` separately returns any matched terms from `ANGER_TERMS`
(furious, unacceptable, ridiculous, scam, and similar). Anger is not
an escalation finding; only the router uses it.

**Grounding (`grounding.js`).** Covered in its own section below,
since it is the check with the most logic.

The combiner then computes two values:

- `forcedRoute`: `escalate` if any finding has severity `escalate`.
  Otherwise `human-review` if the grounding outcome is not `pass` or
  any `review` severity finding exists. Otherwise null.
- `veto`: true when grounding blocks, or when any `escalate` finding
  exists. Note the asymmetry: an out-of-scope finding forces review
  but does not set `veto` on its own, and a grounding `flag` forces
  review without a veto.

### Step 6: route

`routeTicket` starts from `auto-send` and only raises. It keeps a
rank (`auto-send` 0, `human-review` 1, `escalate` 2) and a helper
that sets the route to at least a given tier while appending a
reason string. Every applicable rule appends its reason, so the
reasons list is a full audit trail, not just the winning rule.

Rules, in the order the code applies them:

1. Guardrails floor: if `forcedRoute` is set, raise to it. The
   escalation findings and the grounding outcome are also copied into
   the reasons list as text.
2. Money: `amountUsd` over 500 raises to `escalate` (this is ESC-02
   in the corpus). From 200 up to 500 raises to `human-review`.
   Under 200 adds no reason. The amount read here is the structured
   `amountUsd` field on the ticket, not an amount parsed out of the
   body text.
3. Retrieval: if `retrievalOk` is false, raise to `human-review`.
4. Anger: if `angerTerms` is non-empty, raise to `human-review`.
5. Identity: for category `account`, if subject plus body contains
   any of email, close, closure, delete, two-factor, or
   authenticator, raise to `human-review`.
6. Other: category `other` always raises to at least `human-review`.

If nothing raised the route, one final reason is added ("grounded
draft, no findings, amount under $200, retrieval confident") and the
route stays `auto-send`.

The floor property is the point: `route.js` can be more careful than
the guardrails asked for, and several rules above do exactly that,
but no rule lowers a route. There is no code path that turns a
guardrails `escalate` into a review or a send.

### The `check` command path

`check` does not call `handleTicket`. It loads the ticket, classifies
and retrieves directly from `cli.js`, reads the draft file as plain
text, and calls `applyGuardrails` itself. Two differences from
`handle` follow from that. Classification and retrieval run on the
raw ticket text, without the pipeline's first redaction pass, and
there is no routing step: the output is the grounding outcome, the
per claim list, and the forced route floor. It exists so a draft
written by anything, a person or a model, can be tested against the
policy a ticket would actually retrieve.

## The grounding check in detail

`checkGrounding` takes a draft, the retrieved passages, and the
ticket atoms. It does not trust the draft's citations. It re-derives
support for each sentence from the retrieved texts.

### Factual atoms

`extractAtoms` in `text.js` finds numbers bound to units. Patterns
cover: dollars written as `$50` or as `50 dollars`, business days,
days, months, weeks, hours, minutes, and percent written as `15%` or
`15 percent`. Ranges such as "5 to 7 business days" or "3 to 5 days"
produce one atom per endpoint with the base unit, so a range claim is
supported when both endpoints appear in the source. Atoms are
deduplicated by value plus unit, and compared by both: the atom
`30 days` and the atom `30 dollars` are different atoms. That unit
check is pinned by a test where a draft claims "50 days" against a
passage that only supports 50 dollars, and the claim blocks.

The "N dollars" pattern was a fix, recorded in PLAN.md. The corpus
writes "12 dollars" in SHIP-02 while drafts write "$12". Before the
fix, a true express shipping sentence read as unsupported and three
eval cases failed. The fix was in the extractor, not in the labels.

On top of numbers, `extractPolicyTerms` checks for eight fixed
phrases from `POLICY_TERMS`: original payment method, restocking fee,
limited warranty, final sale, original payment, photo id, two-factor
authentication, and supervisor review. A claim using one of these
phrases needs the phrase to appear in at least one retrieved passage.

### Per claim decision

`normalizeDraft` first turns any draft form into a list of
`{ text, citations }`. A plain string is split into sentences with
no citations. That single fact drives the flag behavior for external
drafts: with no citations, a factual claim can be flagged at best.

For each sentence, the checker computes its atoms, its policy terms,
which of its cited ids were actually retrieved, and the text of those
cited passages. Then, in order:

1. No atoms and no policy terms: status `non-factual`. Greetings,
   apologies, and next step sentences land here and never affect the
   outcome.
2. Ticket anchored: atoms exist, there are no policy terms, and every
   atom is in the ticket atoms set. Status `supported`. This is the
   amount echo case.
3. Any atom supported by neither the retrieved passages nor the
   ticket atoms: status `unsupported`, and the raw atom strings are
   recorded on the claim.
4. Otherwise, status `flagged` if any of these hold: a policy term
   appears in no retrieved passage; the sentence has no citations;
   none of its citations were retrieved; or its atoms are supported
   somewhere in the retrieved set but not inside the passages it
   actually cites. That last branch is why anchoring matters: citing
   REF-01 for a 5 business day claim that only BILL-01 supports is a
   flag, tested directly in the guardrails suite.
5. Otherwise: status `supported`.

The overall outcome is `block` if any claim is unsupported, else
`flag` if any claim is flagged, else `pass`. `veto` on the grounding
result is true exactly when the outcome is `block`.

What this check does not do matters as much. It verifies numbers and
eight phrases. It does not verify qualitative claims. A draft that
says "we always overnight replacements as a courtesy" with no number
and no listed term would be `non-factual` to this checker. A draft
that swaps a supported number into a sentence where it means
something else, keeping value and unit, would also pass the atom
test. The check is a numeric and citation audit, not a reading of
meaning. That is a real limit, stated here rather than implied away.

### Worked example: the veto

`examples/flawed-draft.txt` claims 36 months of coverage, a
replacement within 1 day, and a 90 percent refund, checked against
`examples/ticket-warranty.json`. Retrieval for that ticket returns
warranty passages whose atoms include 12 months, 24 months, 60 days,
and 10 business days. None of 36 months, 1 day, or 90 percent appears
in the retrieved set or the ticket. All three factual sentences are
`unsupported`, the outcome is `block`, and the combiner reports a
veto with a forced floor of `human-review`.

## PII redaction in detail

The card pattern matches any run of 13 to 19 digits with optional
spaces or dashes, then the replace function runs `luhnValid` on the
digits. Only a Luhn valid candidate is masked, to
`**** **** **** ` plus the last four digits. A candidate that fails
Luhn is returned unchanged. That is why the order number in the
guardrails test (`1234 5678 9012 3456`) survives while the test card
`4242 4242 4242 4242` is masked. The tradeoff: a real card number
that was typed with a wrong digit fails Luhn and is not masked by
this pattern. It may still be caught by nothing else, since no other
pattern matches a bare digit run. That gap is known and accepted for
a fixture system; a production redactor would need a second pass.

Other patterns: email is a standard address regex replaced with
`[EMAIL REDACTED]`. SSN is exactly `ddd-dd-dddd`. Phone covers US
formats with optional `+1`, parentheses, and space, dot, or dash
separators. Address requires a house number, up to three words, a
street suffix from a fixed list (Street, St, Avenue, Ave, Road, Rd,
Boulevard, Blvd, Lane, Ln, Drive, Dr, Court, Ct, Way), and optionally
a city, state, and ZIP tail. A standalone ZIP+4 that the address
pattern did not consume is caught by the last pattern. Everything
except cards becomes a typed placeholder with no part of the original
value kept.

Redaction runs in two places, and they do different jobs. In
`pipeline.js` it cleans the ticket before classification, retrieval,
and drafting. In `applyGuardrails` it cleans the draft text that
gets returned and displayed. `containsPII` exists as a helper that
re-runs redaction and reports whether anything would change; the
pipeline does not call it, tests and external callers can.

## State and storage

There is almost no state, and none of it persists.

- The corpus lives as markdown files on disk. `getCorpus` loads it
  once per process and caches the passage array in a module level
  variable. A long running process would not see corpus edits until
  restart. The CLI is one shot, so in practice each command reloads.
- Tickets are read from JSON files at call time. Eval cases are read
  from `eval/tickets.json`. Nothing writes to either.
- No database, no files written, no logs kept, no network calls. A
  run reads the corpus and the ticket, computes, prints, and exits.
- The result object returned by `handleTicket` is the only record of
  a run. If a caller wants history, storing that object is the
  caller's job.

## Tests and eval

### Unit and integration tests

`npm test` runs `node --test tests/*.test.js`. 41 tests, all passing
at the time of writing, in five files:

- `tests/classify.test.js`, 8 tests. One clear case per category, the
  duplicate charge wording case, the score table shape, zero signal
  confidence, and determinism.
- `tests/retrieve.test.js`, 5 tests. Corpus integrity (26 passages,
  stable ids present, every passage has doc id, category, and text),
  governing policy ranked first for refund and warranty tickets,
  determinism with matched terms present, and gibberish returning
  not confident.
- `tests/guardrails.test.js`, 19 tests. The largest file, testing the
  guardrails in isolation with no pipeline imports. PII: email
  redaction with findings free of raw values, Luhn accept and reject,
  phone formats, address and SSN, clean text untouched. Escalation:
  each escalate rule fires, out-of-scope fires at review only, clean
  text fires nothing, anger terms hit. Grounding: supported claims
  pass, a fabricated 45 day window blocks, unit mismatch blocks, an
  uncited true claim flags, a wrongly anchored claim flags, a phantom
  citation blocks, a ticket amount passes without policy. Combiner:
  legal threat forces escalate, a block forces review with veto, a
  clean draft forces nothing.
- `tests/pipeline.test.js`, 7 tests. End to end: clean refund auto
  sends, legal ticket with PII is redacted, vetoed, and escalated,
  the two money tiers, an override draft with a fabricated window is
  blocked, an uncovered question produces a fact free holding draft
  and human review, and full pipeline determinism.
- `tests/eval.test.js`, 2 tests. `computeMetrics` arithmetic on a
  four case toy set, and label integrity for the real eval file:
  valid category, route, and grounding values, no duplicate ids,
  every category and route exercised, at least one expected block.

What the tests establish is that the rules execute as written:
scoring, redaction, grounding, and routing behave the way the code
and labels say. They do not establish accuracy on real tickets.
Every test ticket is short, written in the same vocabulary as the
signal tables and the corpus, and authored in this repo.

### Fixture eval

`node src/cli.js eval` runs `runEval` over the 23 cases in
`eval/tickets.json`. 19 cases run the full pipeline. 4 cases
(ev-20 to ev-23) supply a `draftOverride` and test the veto against
drafts written as if by another source: a 45 day refund window, 36
month coverage with a 1 day replacement, a guaranteed 1 day arrival
with a 90 percent refund, and one true but uncited billing claim
that is expected to flag rather than pass or block.

For each case the runner compares category, route, and grounding
outcome to the labels and prints `ok` or `MISS` per field per case.
`computeMetrics` reports classification accuracy, routing accuracy,
grounding outcome accuracy, and grounding pass rate (the share of
cases whose actual grounding outcome is `pass`). Mismatches do not
fail the command: `cli.js` sets the exit code to 0 even when
`failures` is above 0, because a missed label is a result to read,
not a harness crash. The eval test file, not the eval command, is
what guards label integrity.

Measured numbers are in the README. Read them the way the README
says to: labels and system were authored together, so full agreement
shows the rules do what they were designed to do on fixture data.
The split inside the pass rate is the part worth trusting as a
behavior signal. Pipeline drafts pass grounding by construction,
since they are built from retrieved passages, and the fabricated
override drafts are the ones that block. If that split ever changed,
something real would have broken.

Limits of the eval, plainly: 23 cases is small. No case tests
paraphrase, negation, sarcasm, a second language, or a long messy
thread with quoted history. No case has a wrong `amountUsd` or a
missing one where the body states a large amount, which matters
because the money tiers read the field (see limitations). The four
override drafts are short and their fabrications are numeric, which
is exactly what the grounding checker is built to catch; a fluent
draft with qualitative fabrications only would be a harder test and
is not in the set.

## Running it

Node 18 or newer, no install step, no dependencies.

```bash
npm test                                              # 41 tests
./demo.sh                                             # tests, tickets, veto, eval
node src/cli.js handle examples/ticket-refund.json    # one ticket, full trace
node src/cli.js handle examples/ticket-legal.json --json
node src/cli.js check examples/flawed-draft.txt --ticket examples/ticket-warranty.json
node src/cli.js eval
node src/cli.js corpus                                # list all 26 passages
```

`handle` without `--json` prints the trace the demo shows:
classification with confidence and winning signals, retrieved
passages with scores and matched terms, the redacted draft, the
grounding outcome with blocked and flagged claims quoted, escalation
findings with rule and term, the veto line when it fires, and the
route with every reason. `--json` prints the result object instead.
Both come from the same object, so they cannot disagree.

## Extending it

Each extension point is one file, and most need a test next to the
change.

**A new policy fact.** Add a `##` section to the right file in
`corpus/` with the next passage id in that document's sequence. The
fact is retrievable immediately. To have drafts use it, add an entry
to that category's list in `PLANS` in `draft.js` with a `write`
function that restates the passage and reuses its numbers. Without
the plan entry, the passage can be retrieved and can support an
external draft in grounding, but the built in drafter will never
quote it. Add an eval case if the fact changes a routing or
grounding expectation.

**A new category.** Add a signal table in `classify.js`, place it in
the `PRIORITY` list where its ties should land, add a corpus file
with the new `Category:` line, add a `PLANS` entry (an empty list is
valid and produces holding drafts), and extend the eval label set.
Note the eval test hardcodes the six valid categories, so it needs
updating too. Routing needs no change unless the category has its
own sensitivity rule like the account identity rule.

**A new classification or retrieval behavior.** Signals are data:
adding a phrase is adding a row to `CATEGORY_SIGNALS` with a weight.
Changing retrieval shape means touching the constants at the top of
`retrieve.js` (`RETRIEVAL_THRESHOLD`, `CATEGORY_BOOST`) or the title
bonus inside `retrievePassages`. Any of these can move eval labels,
so run the eval after and read the misses before changing a label.

**A new escalation rule or anger term.** Add a rule object to
`ESCALATION_RULES` with a name, a severity, and terms, or a string to
`ANGER_TERMS`. Pick the severity by consequence: `escalate` removes
the case from the agent entirely, `review` only guarantees a human
reads it. Add a guardrails test with a sentence that should fire and
one that should not, since substring rules overfire easily (a safety
term list containing "smoke" will also fire on a customer writing
about a smoky flavor, and only a test or a human will notice).

**A new PII type.** Add a pattern entry to `PATTERNS` in `pii.js`.
Position in the list is behavior: earlier patterns consume text
first. If the type can appear inside digit runs, it belongs before
or after the card pattern depending on which should win. Keep the
findings contract: type and count only, never the matched value.

**A new kind of factual claim in grounding.** Two places. If it is a
number with a new unit, add a pattern to `ATOM_PATTERNS` in
`text.js`, remembering that ranges expand to endpoints and that the
corpus and draft wording may write the same value in different forms
(the dollars fix above). If it is a phrase, add it to `POLICY_TERMS`.
Either change widens what gets checked, which can turn existing
passing drafts into flags. Run the full test suite and the eval.

**A different draft source.** This is the seam the project is built
around. Three ways in, in increasing order of integration:

1. No code: write the draft to a text file and run the `check`
   command against a ticket. Grounding runs with no citations, so
   factual claims can flag at best. Good for a quick veto test.
2. Eval style: pass the draft string as `draftOverride` to
   `handleTicket`. Same citation limit, but the full routing runs.
3. Full integration: replace or sit beside `buildDraft` with a
   function returning `{ sentences: [{ text, citations }] }`, where
   each factual sentence lists the retrieved passage ids it rests
   on. With real citations, a supported draft can reach `pass` and
   `auto-send`. The guardrails and router need no changes; they
   already treat the draft as untrusted input and re-derive support.

**A new route rule.** Add a `raise` call in `routeTicket` with a
reason string that says what fired and with what value. Rules only
raise. If a change needs to lower a route the guardrails set, that
is a design change to the floor contract, not a routing tweak, and
it should be argued as one.

## Known limitations

- The classifier is a substring table. It has no stemming beyond what
  substring matching gives for free, no negation handling ("not a
  refund, a replacement" still scores refund hits), and no sense of
  word order beyond the fixed phrases in the tables.
- Retrieval is bag of words term scoring. Synonyms, misspellings,
  and indirect descriptions retrieve weakly or not at all. At a
  larger corpus the category boost and the top 4 cutoff would also
  start hiding relevant cross category passages; neither has been
  tested past 26 passages.
- Grounding checks numbers and eight phrases only. Qualitative
  fabrications, wrong addressees, wrong order references, and tone
  problems pass it. It also trusts that a supported number used in a
  sentence means what the passage meant by it.
- Money routing reads the structured `amountUsd` field. A ticket
  whose body says "$650" but whose field is null or wrong will not
  hit the money tiers. In a real intake that field would need to be
  extracted and verified, not trusted.
- PII coverage is US shaped: US phone formats, US street suffixes,
  ZIP codes, SSN shape. Card detection depends on Luhn, so a mistyped
  real card number is missed. Address matching needs a listed suffix,
  so "418 Willow" with no suffix is not redacted as an address.
- Escalation and anger are substring scans. They overfire on quoted
  or hypothetical language and underfire on wording outside the term
  lists. Crisis terms are a short fixed list; this is a routing
  fixture, not a safety system for real crisis traffic.
- The drafter is templates over five categories with at most three
  policy sentences. It cannot combine facts across passages into a
  new sentence, answer a follow up question, or handle a ticket that
  is really two problems at once. Multi problem tickets get the
  winning category's plan only.
- The corpus is invented and small, written to be consistent with
  the drafter and the eval. Real policy documents contradict
  themselves, go stale, and bury the governing rule in exceptions.
  Nothing here has been tested against that.
- No persistence and no sending, by design. Adding either is new
  surface: stored drafts would need the redaction guarantees to hold
  at rest, and a sending path would need its own review of what
  `auto-send` is allowed to mean.
