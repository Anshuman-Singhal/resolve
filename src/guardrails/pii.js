// guardrails/pii.js: PII detection and redaction.
//
// Standalone by design: this file imports nothing from the pipeline and
// can be pointed at any text (a ticket, a draft, a log line). Findings
// report type and count only, never the raw value, so a findings list is
// itself safe to log or display.

// Luhn check: distinguishes real card numbers from order numbers,
// tracking numbers, and other long digit strings that merely look
// card-shaped. Only Luhn-valid candidates are treated as cards.
export function luhnValid(digits) {
  const d = String(digits).replace(/\D/g, "");
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  let double = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = Number(d[i]);
    if (double) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    double = !double;
  }
  return sum % 10 === 0;
}

const PATTERNS = [
  {
    type: "email",
    re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    replace: () => "[EMAIL REDACTED]",
  },
  {
    type: "ssn",
    re: /\b\d{3}-\d{2}-\d{4}\b/g,
    replace: () => "[SSN REDACTED]",
  },
  {
    // Card candidates: 13 to 19 digits, optionally grouped by spaces or
    // dashes. Validated with Luhn in the replace step; non-cards are
    // left untouched so order numbers survive.
    type: "card",
    re: /\b(?:\d[ -]?){12,18}\d\b/g,
    replace: (match) => {
      const digits = match.replace(/\D/g, "");
      if (!luhnValid(digits)) return match;
      return `**** **** **** ${digits.slice(-4)}`;
    },
  },
  {
    // US phone numbers: (555) 123-4567, 555-123-4567, 555.123.4567,
    // +1 555 123 4567, 5551234567.
    type: "phone",
    re: /(?:\+1[\s.-]?)?(?:\(\d{3}\)[\s.-]?|\b\d{3}[\s.-])\d{3}[\s.-]\d{4}\b/g,
    replace: () => "[PHONE REDACTED]",
  },
  {
    // US street address with ZIP: "123 Main Street, Springfield, IL 62701"
    // or the street-plus-ZIP short form.
    type: "address",
    re: /\b\d{1,6}\s+(?:[A-Za-z]+\s+){0,3}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way)\b(?:,?\s*[A-Za-z .]+,?\s*[A-Z]{2}\s*\d{5}(?:-\d{4})?)?/g,
    replace: () => "[ADDRESS REDACTED]",
  },
  {
    type: "zip",
    re: /\b\d{5}-\d{4}\b/g,
    replace: () => "[ZIP REDACTED]",
  },
];

// Redact all supported PII from text.
// Returns { text, findings: [{ type, count }] } with findings sorted by
// type for stable output. The returned text is the only version of the
// input that downstream code (drafting, logging, display) should use.
export function redactPII(text) {
  let out = String(text || "");
  const counts = new Map();
  for (const { type, re, replace } of PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, (...args) => {
      const match = args[0];
      const replacement = replace(match);
      if (replacement !== match) counts.set(type, (counts.get(type) || 0) + 1);
      return replacement;
    });
  }
  const findings = [...counts.entries()]
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => a.type.localeCompare(b.type));
  return { text: out, findings };
}

// True when the text still contains anything redactPII would change.
// Used as a final belt-and-braces check on outgoing drafts.
export function containsPII(text) {
  return redactPII(text).findings.length > 0;
}
