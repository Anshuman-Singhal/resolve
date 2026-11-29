// classify.js: deterministic ticket classifier.
//
// Weighted keyword and phrase scoring, one table per category. Phrases
// score more than single words because they are less ambiguous ("charged
// twice" is billing; "charge" alone could be several things). The full
// score table is returned with every result so a misclassification can be
// debugged by reading numbers, not by guessing.
//
// Categories: refund, shipping, warranty, billing, account, other.

// Each entry: [phrase, weight]. Matching is substring based on the
// lowercased subject plus body, so "refunded" style variants still hit
// their stem entries ("refund" matches inside "refunded" too).
export const CATEGORY_SIGNALS = {
  refund: [
    ["refund", 3], ["return the", 2], ["return it", 2], ["return my", 2],
    ["send it back", 3], ["send back", 2], ["money back", 3],
    ["return shipping", 1], ["changed my mind", 2], ["do not want it", 2],
    ["don't want it", 2], ["final sale", 1],
  ],
  shipping: [
    ["shipping", 2], ["delivery", 2], ["delivered", 1], ["package", 2],
    ["tracking", 3], ["arrive", 2], ["arrived late", 2], ["late delivery", 3],
    ["express", 1], ["address change", 2], ["change the address", 2],
    ["lost package", 3], ["never arrived", 3], ["still not here", 2],
    ["in transit", 2], ["carrier", 1], ["ship date", 2],
  ],
  warranty: [
    ["warranty", 3], ["stopped working", 3], ["broke", 2], ["broken", 2],
    ["defect", 3], ["defective", 2], ["not working", 2], ["malfunction", 3],
    ["repair", 2], ["under warranty", 3], ["cracked screen", 1],
    ["dropped", 1], ["spilled", 1], ["overheating", 2], ["dead on arrival", 2],
  ],
  billing: [
    ["charged twice", 4], ["double charged", 4], ["duplicate charge", 4], ["charged", 2],
    ["charge on my card", 3], ["invoice", 3], ["receipt", 2],
    ["price adjustment", 3], ["price dropped", 3], ["billing", 3],
    ["subscription", 2], ["renewal charge", 3], ["overcharged", 3],
    ["payment method", 1], ["tax", 1],
  ],
  account: [
    ["password", 3], ["sign in", 2], ["log in", 2], ["login", 2],
    ["email address", 2], ["change my email", 3], ["close my account", 3],
    ["delete my account", 3], ["account closure", 3], ["two-factor", 3],
    ["authenticator", 3], ["locked out", 3], ["reset link", 2],
    ["export my", 2], ["my account", 1],
  ],
};

// Tie-breaking priority when two categories score equally. Action
// categories that carry money or identity risk win over shipping, and
// anything specific wins over "other" (which only wins at zero signal).
const PRIORITY = ["billing", "refund", "warranty", "account", "shipping", "other"];

export function classifyTicket(ticket) {
  const text = `${ticket.subject || ""} ${ticket.body || ""}`.toLowerCase();
  const scores = {};
  const hits = {};
  for (const [category, signals] of Object.entries(CATEGORY_SIGNALS)) {
    scores[category] = 0;
    hits[category] = [];
    for (const [phrase, weight] of signals) {
      if (text.includes(phrase)) {
        scores[category] += weight;
        hits[category].push(phrase);
      }
    }
  }
  scores.other = 0;

  // Winner: highest score, ties broken by PRIORITY order. Zero signal
  // everywhere means the ticket is genuinely "other".
  let winner = "other";
  let best = 0;
  for (const category of PRIORITY) {
    if (scores[category] > best) {
      best = scores[category];
      winner = category;
    }
  }

  // Confidence: winner's share of total signal, a simple honest proxy.
  // 0 when there was no signal at all.
  const total = Object.values(scores).reduce((a, b) => a + b, 0);
  const confidence = total === 0 ? 0 : Number((best / total).toFixed(2));

  return {
    category: winner,
    confidence,
    scores,
    hits: hits[winner] || [],
  };
}
