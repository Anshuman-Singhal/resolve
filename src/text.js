// text.js: shared text utilities.
//
// Retrieval, classification, and grounding all need to see text the same
// way, so tokenizing and fact extraction live here exactly once. If the
// retriever and the grounding checker disagreed about what "30 days"
// means, the grounding check would be meaningless.

// Words that carry no topical signal. Kept small and explicit on purpose:
// a reader should be able to predict retrieval behavior from this list.
export const STOPWORDS = new Set([
  "a", "an", "the", "and", "or", "but", "if", "then", "than", "so",
  "i", "me", "my", "we", "you", "your", "it", "its", "this", "that",
  "is", "are", "was", "were", "be", "been", "am", "do", "does", "did",
  "can", "could", "will", "would", "should", "to", "of", "in", "on",
  "for", "with", "at", "by", "from", "as", "into", "about", "after",
  "before", "when", "what", "why", "how", "please", "hi", "hello",
  "no", "not", "now", "again", "any", "all", "there", "here", "one",
  "thanks", "thank", "just", "really", "very", "get", "got", "want",
]);

// Lowercase, strip punctuation, split on whitespace.
export function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^-+|-+$/g, ""))
    .filter(Boolean);
}

// Content tokens: tokenize minus stopwords. Used for scoring.
export function contentTokens(text) {
  return tokenize(text).filter((t) => !STOPWORDS.has(t));
}

// Split a draft or passage into sentences. Good enough for the short,
// well-punctuated texts this project handles, and deterministic.
export function splitSentences(text) {
  const cleaned = String(text || "").replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  const parts = cleaned.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [];
  return parts.map((s) => s.trim()).filter(Boolean);
}

// A factual atom: a number bound to a unit, for example "30 days",
// "5 business days", "$50", "14 days", "60 minutes", "24 months", "15%".
// Grounding compares atoms by value AND unit, so "30 days" is never
// supported by "30 dollars" elsewhere in a passage.
const ATOM_PATTERNS = [
  { re: /\$\s?(\d[\d,]*(?:\.\d{1,2})?)/g, unit: "dollars" },
  { re: /(\d[\d,]*)\s*dollars/g, unit: "dollars" },
  { re: /(\d[\d,]*)\s*(?:to|-)\s*(\d[\d,]*)\s*business days?/g, unit: "business-days-range" },
  { re: /(\d[\d,]*)\s*business days?/g, unit: "business-days" },
  { re: /(\d[\d,]*)\s*(?:to|-)\s*(\d[\d,]*)\s*days?/g, unit: "days-range" },
  { re: /(\d[\d,]*)\s*days?/g, unit: "days" },
  { re: /(\d[\d,]*)\s*months?/g, unit: "months" },
  { re: /(\d[\d,]*)\s*weeks?/g, unit: "weeks" },
  { re: /(\d[\d,]*)\s*hours?/g, unit: "hours" },
  { re: /(\d[\d,]*)\s*minutes?/g, unit: "minutes" },
  { re: /(\d[\d,]*)\s*(?:percent|%)/g, unit: "percent" },
];

// Extract factual atoms from text. Returns [{ value, unit, raw }].
// Ranges produce one atom per endpoint plus the range atom itself is
// normalized away: a claim of "5 to 7 business days" is supported when
// both 5 and 7 appear as business-days values in the source text.
export function extractAtoms(text) {
  const src = String(text || "").toLowerCase();
  const atoms = [];
  const seen = new Set();
  const push = (value, unit, raw) => {
    const key = `${value}|${unit}`;
    if (seen.has(key)) return;
    seen.add(key);
    atoms.push({ value: Number(value), unit, raw: raw.trim() });
  };
  for (const { re, unit } of ATOM_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src)) !== null) {
      if (unit.endsWith("-range")) {
        const base = unit.replace("-range", "");
        push(m[1].replace(/,/g, ""), base, m[0]);
        push(m[2].replace(/,/g, ""), base, m[0]);
      } else {
        push(m[1].replace(/,/g, ""), unit, m[0]);
      }
    }
  }
  return atoms;
}

// Policy terms: multi-word phrases that carry policy meaning even without
// a number. A draft claim using one of these phrases needs the phrase (or
// its key words) to appear in a retrieved passage.
export const POLICY_TERMS = [
  "original payment method",
  "restocking fee",
  "limited warranty",
  "final sale",
  "original payment",
  "photo id",
  "two-factor authentication",
  "supervisor review",
];

export function extractPolicyTerms(text) {
  const lower = String(text || "").toLowerCase();
  return POLICY_TERMS.filter((term) => lower.includes(term));
}
