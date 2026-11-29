// retrieve.js: deterministic policy retrieval by term scoring.
//
// Score(passage) = sum over shared content tokens of tf * idf, plus a
// category boost when the passage category matches the ticket category.
// No embeddings, no randomness: the same ticket always retrieves the same
// passages in the same order, and `matchedTerms` explains why each
// passage ranked where it did.

import { contentTokens } from "./text.js";

// Passages scoring below this are treated as "no governing policy found".
// The router uses the top score against this threshold to decide whether
// retrieval was confident enough for an auto-send.
export const RETRIEVAL_THRESHOLD = 1.2;

// Boost applied when a passage's category equals the ticket category.
// Retrieval should prefer the governing policy of the ticket's own area,
// while still letting a strongly matching cross-category passage (for
// example the escalation policy) surface.
export const CATEGORY_BOOST = 1.5;

export function retrievePassages(ticket, category, passages, topK = 4) {
  const queryText = `${ticket.subject || ""} ${ticket.body || ""}`;
  const queryTokens = [...new Set(contentTokens(queryText))];

  // Document frequency across the corpus, for inverse document frequency.
  const df = new Map();
  const passageTokens = passages.map((p) => {
    const toks = contentTokens(`${p.title} ${p.text}`);
    for (const t of new Set(toks)) df.set(t, (df.get(t) || 0) + 1);
    return toks;
  });
  const N = passages.length;
  const idf = (t) => Math.log(1 + N / (1 + (df.get(t) || 0))) + 0.1;

  const scored = passages.map((passage, i) => {
    const toks = passageTokens[i];
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    let score = 0;
    const matchedTerms = [];
    for (const t of queryTokens) {
      if (tf.has(t)) {
        score += (1 + Math.log(tf.get(t))) * idf(t);
        matchedTerms.push(t);
      }
    }
    // Title terms are stronger evidence of topic than body terms.
    const titleTokens = new Set(contentTokens(passage.title));
    for (const t of queryTokens) {
      if (titleTokens.has(t)) score += 0.75 * idf(t);
    }
    const categoryMatch = passage.category === category;
    if (categoryMatch && score > 0) score += CATEGORY_BOOST;
    return {
      id: passage.id,
      docId: passage.docId,
      category: passage.category,
      title: passage.title,
      text: passage.text,
      score: Number(score.toFixed(3)),
      matchedTerms,
      categoryMatch,
    };
  });

  return scored
    .filter((p) => p.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, topK);
}

// True when retrieval looks strong enough to ground an auto-sent reply:
// a confident top score and at least one passage from the ticket's own
// category (or from the escalation policy, which governs any category).
export function retrievalConfident(retrieved, category) {
  if (!retrieved.length) return false;
  if (retrieved[0].score < RETRIEVAL_THRESHOLD) return false;
  return retrieved.some((p) => p.category === category || p.category === "other");
}
