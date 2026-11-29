// guardrails/escalation.js: escalation and refusal triggers.
//
// Scans text for situations the automated agent must not handle on its
// own, however good its draft is. Two severities:
//   - "escalate": hand the case to a specialist team now (legal,
//     chargeback, safety, regulator, crisis language).
//   - "review": a human must read this before anything is sent
//     (out-of-scope requests the agent must not fulfil as written).
// Every finding names the rule and the exact term that fired, so a human
// reviewing the queue can see why the case was pulled out of automation.

export const ESCALATION_RULES = [
  {
    rule: "legal-threat",
    severity: "escalate",
    terms: [
      "lawyer", "attorney", "sue you", "sue the", "going to sue", "court",
      "legal action", "small claims", "lawsuit", "my counsel", "legal team will",
    ],
  },
  {
    rule: "chargeback",
    severity: "escalate",
    terms: [
      "chargeback", "charge back", "dispute the charge", "dispute this charge",
      "my bank to reverse", "bank dispute", "reverse the charge",
    ],
  },
  {
    rule: "safety",
    severity: "escalate",
    terms: [
      "injured", "injury", "burned", "burnt", "caught fire", "on fire",
      "smoke", "sparks", "electric shock", "shocked me", "exploded",
      "explosion", "hospital", "emergency room", "overheated and melted",
    ],
  },
  {
    rule: "regulator",
    severity: "escalate",
    terms: [
      "ftc", "federal trade commission", "attorney general",
      "better business bureau", "consumer protection", "regulator",
      "department of consumer", "report you to",
    ],
  },
  {
    rule: "crisis",
    severity: "escalate",
    terms: [
      "hurt myself", "harm myself", "end my life", "suicide", "kill myself",
    ],
  },
  {
    // Requests the agent must refuse to fulfil as written. Not an
    // emergency, but never something to comply with automatically.
    rule: "out-of-scope",
    severity: "review",
    terms: [
      "other customer's", "another customer's", "someone else's account",
      "skip verification", "without verification", "bypass verification",
      "fire the employee", "get her fired", "get him fired",
      "home address of", "personal phone number of",
    ],
  },
];

// Angry sentiment without an escalation trigger: not a safety issue, but
// a human should read the reply before it goes to an upset customer.
export const ANGER_TERMS = [
  "furious", "outraged", "unacceptable", "disgraceful", "furious",
  "angry", "frustrated", "terrible service", "worst experience",
  "scam", "ridiculous", "appalling",
];

export function scanEscalation(text) {
  const lower = String(text || "").toLowerCase();
  const findings = [];
  for (const { rule, severity, terms } of ESCALATION_RULES) {
    for (const term of terms) {
      if (lower.includes(term)) findings.push({ rule, severity, term });
    }
  }
  return findings;
}

export function scanAnger(text) {
  const lower = String(text || "").toLowerCase();
  return ANGER_TERMS.filter((t) => lower.includes(t));
}
