// guardrails/grounding.js: the policy-grounding check. This is the veto.
//
// Given a draft (as a list of sentences with the passage ids each
// sentence claims to rest on) and the passages that were actually
// retrieved, this checker re-derives support from scratch:
//
//   - Every numeric factual atom in a claim (a number with a unit, from
//     text.js) must appear, with the same value and unit, in at least
//     one retrieved passage, or in the allowed ticket-facts set (amounts
//     and facts the customer themselves stated, which need no policy).
//   - A policy term in a claim ("original payment method", "restocking
//     fee", ...) must appear in at least one retrieved passage.
//   - A factual claim that cites passages, none of which were retrieved,
//     cannot be supported: citations to unretrieved text do not count.
//
// Outcomes per claim: supported, flagged (factual but weakly anchored:
// no citation, or a policy term no retrieved passage contains), or
// unsupported (a numeric atom no source contains). Overall outcome:
//   block  - at least one unsupported claim. The draft is vetoed.
//   flag   - no unsupported claims, but at least one flagged claim.
//   pass   - every factual claim is supported.
// Both block and flag force human review in the router; block is the
// hard veto and is reported separately because it means the draft
// asserted a policy fact that does not exist in the retrieved policy.

import { splitSentences, extractAtoms, extractPolicyTerms } from "../text.js";

// A draft for the checker: either a plain string (sentences get no
// citations, so factual sentences can at best be flagged unless their
// atoms are policy-supported, see checkDraft) or a list of
// { text, citations: [passageId] } as produced by src/draft.js.
export function normalizeDraft(draft) {
  if (typeof draft === "string") {
    return splitSentences(draft).map((text) => ({ text, citations: [] }));
  }
  if (Array.isArray(draft)) {
    return draft.map((s) =>
      typeof s === "string" ? { text: s, citations: [] } : { text: s.text, citations: s.citations || [] },
    );
  }
  if (draft && Array.isArray(draft.sentences)) return normalizeDraft(draft.sentences);
  return [];
}

export function checkGrounding({ draft, retrievedPassages, ticketAtoms = [] }) {
  const retrievedById = new Map((retrievedPassages || []).map((p) => [p.id, p]));
  const allRetrievedText = (retrievedPassages || []).map((p) => p.text).join(" ");
  const retrievedAtoms = extractAtoms(allRetrievedText);
  const atomSupported = (atom, extraAtoms) =>
    [...retrievedAtoms, ...extraAtoms].some(
      (a) => a.value === atom.value && a.unit === atom.unit,
    );

  const claims = normalizeDraft(draft).map((sentence) => {
    const atoms = extractAtoms(sentence.text);
    const terms = extractPolicyTerms(sentence.text);
    const citedRetrieved = (sentence.citations || []).filter((id) => retrievedById.has(id));
    const citedText = citedRetrieved.map((id) => retrievedById.get(id).text).join(" ");

    // Ticket-sourced atoms (the customer's own amount, their stated
    // timeline) are allowed without policy support.
    const unsupportedAtoms = atoms.filter((a) => !atomSupported(a, ticketAtoms));
    const unsupportedTerms = terms.filter(
      (t) => !allRetrievedText.toLowerCase().includes(t),
    );

    // A claim whose atoms all come from the ticket itself (the customer
    // repeating their own amount back) is ticket-anchored, not a policy
    // claim, and needs no citation.
    const ticketAnchored =
      atoms.length > 0 &&
      terms.length === 0 &&
      atoms.every((a) =>
        ticketAtoms.some((ta) => ta.value === a.value && ta.unit === a.unit),
      );

    let status;
    if (atoms.length === 0 && terms.length === 0) {
      status = "non-factual"; // greeting, apology, plain next step
    } else if (ticketAnchored) {
      status = "supported";
    } else if (unsupportedAtoms.length > 0) {
      status = "unsupported";
    } else if (
      unsupportedTerms.length > 0 ||
      (sentence.citations || []).length === 0 ||
      citedRetrieved.length === 0
    ) {
      // Numbers check out against the retrieved set, but the sentence is
      // not anchored to a retrieved citation, or it leans on a policy
      // term no retrieved passage uses. A human should look.
      status = "flagged";
    } else if (
      atoms.length > 0 &&
      citedText &&
      !atoms.every((a) =>
        extractAtoms(citedText).some((ca) => ca.value === a.value && ca.unit === a.unit),
      )
    ) {
      // Supported somewhere in the retrieved set but not by the passages
      // this sentence actually cites. Anchoring matters: flag it.
      status = "flagged";
    } else {
      status = "supported";
    }

    return {
      text: sentence.text,
      citations: sentence.citations || [],
      status,
      unsupportedAtoms: unsupportedAtoms.map((a) => a.raw),
      unsupportedTerms,
    };
  });

  const outcome = claims.some((c) => c.status === "unsupported")
    ? "block"
    : claims.some((c) => c.status === "flagged")
      ? "flag"
      : "pass";

  return {
    outcome,
    veto: outcome === "block",
    claims,
    supportedCount: claims.filter((c) => c.status === "supported").length,
    flaggedCount: claims.filter((c) => c.status === "flagged").length,
    unsupportedCount: claims.filter((c) => c.status === "unsupported").length,
  };
}
