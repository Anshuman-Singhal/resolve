// pipeline.js: the five-step orchestration.
//
//   1. redact     the ticket is PII-redacted before anything echoes it
//   2. classify   deterministic category plus inspectable score table
//   3. retrieve   ranked policy passages with matched terms
//   4. draft      built only from retrieved passages (or a supplied
//                 override draft, used by the eval to test the veto
//                 against drafts from other sources)
//   5. guardrails PII, escalation, grounding; may veto the draft
//   6. route      explicit rules; guardrails forcedRoute is a floor
//
// The result object is the single source the CLI renders, in text or
// JSON, so both views always agree.

import { loadCorpus } from "./corpus.js";
import { classifyTicket } from "./classify.js";
import { retrievePassages, retrievalConfident } from "./retrieve.js";
import { buildDraft } from "./draft.js";
import { applyGuardrails, redactPII } from "./guardrails/index.js";
import { routeTicket } from "./route.js";

let cachedCorpus = null;
export function getCorpus() {
  if (!cachedCorpus) cachedCorpus = loadCorpus();
  return cachedCorpus;
}

export function handleTicket(ticket, { corpus = getCorpus(), draftOverride = null } = {}) {
  // Step 1: redact first. Classification and retrieval run on the
  // redacted text too: a card number should influence nothing downstream.
  const rawText = `${ticket.subject || ""} ${ticket.body || ""}`;
  const redacted = redactPII(rawText);
  const safeTicket = {
    ...ticket,
    subject: redactPII(ticket.subject || "").text,
    body: redactPII(ticket.body || "").text,
  };

  // Steps 2 and 3.
  const classification = classifyTicket(safeTicket);
  const retrieved = retrievePassages(safeTicket, classification.category, corpus);
  const retrievalOk = retrievalConfident(retrieved, classification.category);

  // Step 4: draft. An override draft (a plain string) simulates a draft
  // written by another source, for example a live model: the guardrails
  // layer does not care where a draft came from.
  const draft = draftOverride
    ? { sentences: null, text: draftOverride, override: true }
    : buildDraft({ ticket: safeTicket, category: classification.category, retrievedPassages: retrieved });
  const draftForGuardrails = draftOverride || draft;

  // Step 5: guardrails on the original ticket (for PII and escalation
  // context) and the draft as written.
  const guardrails = applyGuardrails({
    ticket,
    draft: draftForGuardrails,
    retrievedPassages: retrieved,
  });

  // Step 6: route.
  const routing = routeTicket({
    ticket,
    category: classification.category,
    retrievedPassages: retrieved,
    retrievalOk,
    guardrails,
  });

  return {
    ticketId: ticket.id || null,
    ticketPIIFindings: redacted.findings,
    classification,
    retrieved,
    retrievalOk,
    draft: {
      text: guardrails.pii.redactedDraftText,
      override: Boolean(draftOverride),
      policySentencesUsed: draft.policySentencesUsed ?? null,
    },
    guardrails: {
      piiDraftFindings: guardrails.pii.draftFindings,
      escalationFindings: guardrails.escalation.findings,
      angerTerms: guardrails.angerTerms,
      grounding: guardrails.grounding,
      veto: guardrails.veto,
      forcedRoute: guardrails.forcedRoute,
    },
    route: routing.route,
    routeReasons: routing.reasons,
  };
}
