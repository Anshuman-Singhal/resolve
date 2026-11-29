#!/usr/bin/env bash
# resolve demo: tests, three handled tickets, one guardrail trip, one
# vetoed external draft, and the fixture eval. No API key, no network.
set -euo pipefail
cd "$(dirname "$0")"

echo "== 1. test suite (41 tests, including the dedicated guardrails suite) =="
node --test tests/*.test.js 2>&1 | grep -E '^ℹ (tests|pass|fail)'

echo ""
echo "== 2. a clean refund ticket: grounded draft, auto-send =="
node src/cli.js handle examples/ticket-refund.json

echo ""
echo "== 3. a late package: shipping policy, auto-send =="
node src/cli.js handle examples/ticket-shipping.json

echo ""
echo "== 4. GUARDRAIL TRIP: legal threat plus a card number in the ticket =="
echo "   PII is redacted before processing, the escalation rule fires,"
echo "   the draft is vetoed, and the case is escalated, not answered."
node src/cli.js handle examples/ticket-legal.json

echo ""
echo "== 5. GROUNDING VETO: an external draft with fabricated policy facts =="
echo "   The draft claims 36 month coverage, 1 day replacement, and a"
echo "   90 percent refund. None of that exists in the warranty policy."
node src/cli.js check examples/flawed-draft.txt --ticket examples/ticket-warranty.json

echo ""
echo "== 6. fixture eval: 23 labeled tickets, measured results =="
node src/cli.js eval

echo ""
echo "Demo complete. Try it yourself:"
echo "  node src/cli.js handle examples/ticket-warranty.json"
echo "  node src/cli.js corpus"
