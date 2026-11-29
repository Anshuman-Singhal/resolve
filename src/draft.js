// draft.js: build a resolution draft from retrieved passages only.
//
// The key discipline: the drafter receives the retrieved passages, not
// the whole corpus. A helper (fact) looks a passage up inside that
// retrieved set, and a sentence using the passage's facts is emitted
// only when the passage was actually retrieved. If retrieval missed the
// governing passage, the draft falls back to a safe, fact-free holding
// sentence instead of reciting policy from memory. That is what makes
// the grounding check meaningful: a grounded draft is grounded by
// construction, and the checker then verifies it independently.
//
// Draft shape: { sentences: [{ text, citations: [passageId] }] }.
// Keeping citations per sentence (instead of one blob of text) is what
// lets the grounding checker anchor each claim.

// Per-category drafting plans. Each plan names the passage ids whose
// facts answer the category, in the order they should be used, plus a
// function turning a passage into one or two customer-facing sentences.
// The sentences paraphrase the passage closely and reuse its exact
// numbers, which is deliberate: inventing new numbers is the failure
// mode the grounding layer exists to catch.
const PLANS = {
  refund: [
    {
      id: "REF-01",
      write: () =>
        "You can return most items within 30 days of delivery for a full refund.",
    },
    {
      id: "REF-02",
      write: () =>
        "Once the returned item reaches our warehouse, your refund is issued to the original payment method within 5 to 7 business days.",
    },
    {
      id: "REF-03",
      write: () =>
        "We charge no restocking fee, and return shipping is free when an item is defective or damaged in transit.",
    },
    {
      id: "REF-05",
      write: () =>
        "If the item arrived damaged or was the wrong item, we will send a replacement or issue a full refund, whichever you prefer.",
    },
    {
      id: "REF-04",
      write: () =>
        "Items marked final sale cannot be refunded, and digital goods can be refunded within 14 days only if they have not been downloaded or redeemed.",
    },
  ],
  shipping: [
    {
      id: "SHIP-01",
      write: () =>
        "Standard shipping takes 3 to 5 business days, and it is free on orders over $50.",
    },
    {
      id: "SHIP-03",
      write: () =>
        "If your package is delayed more than 3 business days past its estimated delivery date, you can choose a replacement shipment or a full refund of the item and its shipping cost.",
    },
    {
      id: "SHIP-05",
      write: () =>
        "A package with no tracking movement for 7 business days is treated as lost, and we will send a free replacement or a full refund.",
    },
    {
      id: "SHIP-04",
      write: () =>
        "We can change a shipping address free of charge before an order ships; after it ships, the carrier can hold it for pickup.",
    },
    {
      id: "SHIP-02",
      write: () =>
        "Express shipping takes 1 to 2 business days and costs $12 per order.",
    },
  ],
  warranty: [
    {
      id: "WARR-01",
      write: () =>
        "Your product is covered by a 12 month limited warranty from the delivery date, which covers defects in materials and workmanship.",
    },
    {
      id: "WARR-03",
      write: () =>
        "For a covered defect, we repair or replace the product within 10 business days of receiving it, and warranty return shipping is free.",
    },
    {
      id: "WARR-02",
      write: () =>
        "The warranty does not cover accidental damage such as drops, spills, or cracked screens.",
    },
    {
      id: "WARR-04",
      write: () =>
        "Registering your product within 60 days of delivery extends the limited warranty to 24 months.",
    },
  ],
  billing: [
    {
      id: "BILL-01",
      write: () =>
        "When a duplicate charge is verified, the duplicate amount is refunded to the original payment method within 5 business days.",
    },
    {
      id: "BILL-02",
      write: () =>
        "If the price dropped within 14 days of your purchase, we can refund the difference to the original payment method within 5 business days.",
    },
    {
      id: "BILL-03",
      write: () =>
        "A copy of your invoice is available from your account page and can be re-sent by email on request.",
    },
    {
      id: "BILL-04",
      write: () =>
        "Cancelling a subscription stops future charges, and a renewal reminder is sent 3 days before each charge.",
    },
  ],
  account: [
    {
      id: "ACCT-01",
      write: () =>
        "A password reset link expires 60 minutes after it is requested, and a new one can be requested from the sign in page.",
    },
    {
      id: "ACCT-02",
      write: () =>
        "Changing your email address requires verification from both the old and the new address, and a support agent confirms the change.",
    },
    {
      id: "ACCT-03",
      write: () =>
        "You can export your order history before closing your account, and closed accounts are deleted within 30 days.",
    },
    {
      id: "ACCT-04",
      write: () =>
        "Resetting two-factor authentication after losing your authenticator requires identity verification with a photo ID.",
    },
  ],
  other: [],
};

const OPENING = "Thanks for contacting Meridian Goods support.";
const HOLDING =
  "A support specialist will review your case and follow up with the next steps.";
const CLOSING = "Reply to this message if anything is unclear and we will help.";

export function buildDraft({ ticket, category, retrievedPassages }) {
  const retrievedById = new Map(retrievedPassages.map((p) => [p.id, p]));
  const sentences = [{ text: OPENING, citations: [] }];

  // Amount echo: repeating the customer's own amount is a ticket fact,
  // not a policy claim. The grounding checker allows it via ticketAtoms.
  if (ticket.amountUsd != null) {
    sentences.push({
      text: `I can see this case involves $${ticket.amountUsd}.`,
      citations: [],
    });
  }

  const plan = PLANS[category] || [];
  let used = 0;
  for (const step of plan) {
    const passage = retrievedById.get(step.id);
    if (!passage) continue; // Not retrieved: its facts are not ours to use.
    sentences.push({ text: step.write(passage), citations: [step.id] });
    used++;
    if (used >= 3) break; // Keep drafts short: at most 3 policy sentences.
  }

  if (used === 0) {
    // No governing passage retrieved. Say so honestly, claim nothing.
    sentences.push({ text: HOLDING, citations: [] });
  }
  sentences.push({ text: CLOSING, citations: [] });

  return {
    sentences,
    text: sentences.map((s) => s.text).join(" "),
    policySentencesUsed: used,
  };
}
