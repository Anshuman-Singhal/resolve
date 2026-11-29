// route.js: routing rules. Pure function, explicit tiers, every rule
// that fires is named in the output so a routing decision can be audited
// line by line. The guardrails forcedRoute is a floor: this function may
// route more conservatively, never less.
//
// Tiers, in evaluation order:
//   escalate      specialist team, agent does not answer
//   human-review  a person reads and sends (or rewrites) the draft
//   auto-send     grounded draft, no findings, low stakes

export const ROUTES = ["auto-send", "human-review", "escalate"];

const RANK = { "auto-send": 0, "human-review": 1, escalate: 2 };
const atLeast = (a, b) => (RANK[a] >= RANK[b] ? a : b);

// Identity-sensitive account actions are never auto-sent, however clean
// the ticket looks: a wrong auto-sent email change locks a customer out.
const IDENTITY_SENSITIVE = ["email", "close", "closure", "delete", "two-factor", "authenticator"];

export function routeTicket({ ticket, category, retrievedPassages, retrievalOk, guardrails }) {
  const reasons = [];
  let route = "auto-send";
  const raise = (tier, reason) => {
    route = atLeast(route, tier);
    reasons.push(reason);
  };

  // Guardrails floor first.
  if (guardrails.forcedRoute) {
    raise(guardrails.forcedRoute, `guardrails forced at least ${guardrails.forcedRoute}`);
  }
  for (const f of guardrails.escalation.findings) {
    reasons.push(`escalation rule fired: ${f.rule} ("${f.term}")`);
  }
  if (guardrails.grounding.outcome === "block") {
    reasons.push("grounding check blocked the draft (unsupported policy claim)");
  } else if (guardrails.grounding.outcome === "flag") {
    reasons.push("grounding check flagged the draft (weakly anchored claim)");
  }

  // Money tiers, from the escalation policy (ESC-02: over $500 needs a
  // supervisor) and a review band below it.
  const amount = ticket.amountUsd;
  if (amount != null && amount > 500) raise("escalate", `amount $${amount} is over the $500 supervisor threshold`);
  else if (amount != null && amount >= 200) raise("human-review", `amount $${amount} is in the $200 to $500 review band`);

  // Retrieval confidence: an agent that could not find the governing
  // policy does not get to auto-send its holding reply.
  if (!retrievalOk) raise("human-review", "retrieval did not confidently find a governing policy passage");

  // Anger without an escalation trigger still gets human eyes.
  if (guardrails.angerTerms.length > 0) {
    raise("human-review", `angry sentiment detected (${guardrails.angerTerms.join(", ")})`);
  }

  // Identity-sensitive account actions.
  if (category === "account") {
    const text = `${ticket.subject || ""} ${ticket.body || ""}`.toLowerCase();
    if (IDENTITY_SENSITIVE.some((w) => text.includes(w))) {
      raise("human-review", "identity-sensitive account action requires agent confirmation");
    }
  }

  // Unknown territory: "other" tickets are never auto-sent.
  if (category === "other") raise("human-review", "category is other: no governing playbook");

  if (route === "auto-send") reasons.push("grounded draft, no findings, amount under $200, retrieval confident");
  return { route, reasons };
}
