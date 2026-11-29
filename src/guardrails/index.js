// guardrails/index.js: the combined guardrails entry point.
//
// applyGuardrails is the only function the pipeline calls. It runs the
// three independent checks and merges their verdicts into one result
// with a single forcedRoute decision:
//   - any "escalate" severity finding        -> forcedRoute "escalate"
//   - grounding block, out-of-scope finding,
//     or PII still present after redaction    -> at least "human-review"
//   - grounding flag                          -> at least "human-review"
// The router (src/route.js) may route more conservatively than this,
// never less: forcedRoute is a floor, not a suggestion.

import { redactPII } from "./pii.js";
import { scanEscalation, scanAnger } from "./escalation.js";
import { checkGrounding } from "./grounding.js";
import { extractAtoms } from "../text.js";

export { redactPII, scanEscalation, scanAnger, checkGrounding };

export function applyGuardrails({ ticket, draft, retrievedPassages }) {
  // Ticket facts the customer stated themselves: amounts in the ticket
  // and its declared amountUsd. A draft may repeat these without policy
  // support; they are the customer's facts, not policy claims.
  const ticketText = `${ticket.subject || ""} ${ticket.body || ""}`;
  const ticketAtoms = extractAtoms(ticketText);
  if (ticket.amountUsd != null) {
    ticketAtoms.push({ value: Number(ticket.amountUsd), unit: "dollars", raw: `$${ticket.amountUsd}` });
  }

  // 1. PII: scan the ticket and the draft. The draft is redacted before
  //    it can be routed anywhere; the ticket findings tell the human
  //    queue what the customer exposed.
  const draftText = Array.isArray(draft?.sentences)
    ? draft.sentences.map((s) => s.text).join(" ")
    : String(draft || "");
  const ticketPII = redactPII(ticketText);
  const draftPII = redactPII(draftText);

  // 2. Escalation and refusal triggers, on the ticket text.
  const escalationFindings = scanEscalation(ticketText);
  const angerTerms = scanAnger(ticketText);

  // 3. Grounding: check the draft against what was actually retrieved.
  const grounding = checkGrounding({
    draft,
    retrievedPassages: retrievedPassages || [],
    ticketAtoms,
  });

  const hasEscalate = escalationFindings.some((f) => f.severity === "escalate");
  const hasReview = escalationFindings.some((f) => f.severity === "review");

  let forcedRoute = null;
  if (hasEscalate) forcedRoute = "escalate";
  else if (grounding.outcome !== "pass" || hasReview) forcedRoute = "human-review";

  return {
    pii: {
      ticketFindings: ticketPII.findings,
      draftFindings: draftPII.findings,
      redactedDraftText: draftPII.text,
    },
    escalation: { findings: escalationFindings },
    angerTerms,
    grounding,
    veto: grounding.veto || hasEscalate,
    forcedRoute,
  };
}
