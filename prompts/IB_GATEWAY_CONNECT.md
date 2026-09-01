Unblocked: IBKR Pro and Margin upgrades are complete. IB Gateway is
installed locally on the development machine and accepting logins.

Goal for this session: establish a real connection between MIDAS and IB
Gateway, and report honestly on what state the connectivity layer is in.

Work in this order. Report at each numbered step before proceeding.

═══════════════════════════════════════════════════
STEP 1 — Audit before installing
═══════════════════════════════════════════════════

V2Plan2.0 Phase 4 built a connectivity layer — connection supervisor, event
dispatcher, request tracker, readiness gate, client lifecycle probe — and
marked it complete. @stoqey/ib was never installed, so that code has never
run against a real client.

Report:
1. What does src/broker/ import for the IBKR client? Exact module name.
2. Was @stoqey/ib ever in package.json? Check git history.
3. Does docs/CLIENT_LIFECYCLE_PROBE_RESULT.md exist? Does it record an
   OBSERVED result or an inferred one? The probe was meant to determine
   empirically whether the client object survives reconnection — that
   cannot have been observed without the library.
4. Which V2Plan2.0 Phase 4 exit criteria are ticked that could not have
   been genuinely verified without a client library?

STOP AND REPORT. Do not fix anything yet.

═══════════════════════════════════════════════════
STEP 2 — Install and verify compilation
═══════════════════════════════════════════════════

npm install @stoqey/ib

Pin the version. Report which version installed.

Note: this installs on the host for now. Record in the phase log that
node_modules must be rebuilt in-image when containerization lands, so
ARM-built modules do not leak into the Linux image.

Then verify the existing connectivity code compiles against the real
library. Report EVERY mismatch between what the code expects and what the
library provides — method names, event names, callback signatures,
constructor arguments.

STOP AND REPORT the mismatch list before fixing. If the list is long, that
tells us the connectivity layer was written against an assumed API and we
need to decide how to proceed rather than patching blindly.

═══════════════════════════════════════════════════
STEP 3 — Standalone connection probe
═══════════════════════════════════════════════════

Write scripts/verify-gateway.js — standalone, NO MIDAS dependencies.

It must:
- Connect to 127.0.0.1:4002 with a dedicated client ID
- Wait for BOTH nextValidId AND managedAccounts
- Print the account ID, the server version, and the connection time
- Call reqCurrentTime and print the drift against local time
- Call reqAccountSummary and print NetLiquidation and BuyingPower
- Disconnect cleanly
- Exit non-zero on any failure, with a readable reason

This runs before MIDAS works, so it isolates whether a connection problem
is Gateway or MIDAS. It is the tool we will reach for every time something
breaks.

Run it. Report the output verbatim.

Expected: account ID DUT059793, equity matching what I set in Client
Portal.

═══════════════════════════════════════════════════
STEP 4 — Connect MIDAS itself
═══════════════════════════════════════════════════

Only if Step 3 succeeded.

Configure .env for the paper account:
  IBKR_PAPER_HOST=127.0.0.1
  IBKR_PAPER_PORT=4002
  IBKR_PAPER_CLIENT_ID=10
  IBKR_PAPER_ACCOUNT_ID=DUT059793
  IBKR_PAPER_ENABLED=true
  MIDAS_NO_TRADE=true

MIDAS_NO_TRADE must be TRUE and enforced at the adapter boundary. If that
guard does not exist yet, build it before connecting. No order may be
submittable in this session.

Start MIDAS. Report:
- Does the connection reach `ready`?
- Does the readiness gate fire on both nextValidId and managedAccounts?
- Does the account ID from managedAccounts match IBKR_PAPER_ACCOUNT_ID?
- Is market data real-time or delayed? Report the market data type.
- Does the topbar IBKR indicator show connected?
- What does the Health Dashboard show now?

═══════════════════════════════════════════════════
STEP 5 — Report and stop
═══════════════════════════════════════════════════

Produce:
1. Connectivity layer state — does it work, partially work, or need
   rewriting? Be direct.
2. Every Phase 4 exit criterion that should be UNTICKED because it was
   never genuinely verified.
3. What the Health Dashboard shows now, and which panels are still empty.
   The Scheduler, Pipeline, and Database panels do not depend on IBKR — if
   they are still showing `--`, that is a separate defect.
4. What you would do next, and roughly how long.

Do not proceed past this. No strategy instance is enabled. No order is
placed.