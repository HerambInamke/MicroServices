# Pending work: Provenance (MicroServices)

Snapshot: 2026-12-25. Phases 1-6 are built. The web app now covers every role and ships in the compose stack.

## Waiting on the owner

- **Razorpay keys** (test, then live, with "automatic capture" and a webhook). Until they are set, an order stops at
  `confirmed`. Paid, shipped, delivered, reviewed has run on the full stack with signed test webhooks, but never with
  Razorpay itself. With test keys, extend Phase 5 of `scripts/smoke.mjs` to pay, ship, deliver and review.
- **Saree photos for the design check:** about 10 designs, 2-3 photos each, in `<dir>/<design>/<photo>.jpg`. The 0.9
  threshold in `services/counterfeit-detection/app.py` is a placeholder. Run `test_threshold_separates_real_photos`
  (see `docs/CONTRIBUTING.md`), then set it between the two groups.
- **The chain:** private (bundled) or public. Choose before the first real piece; pieces do not move between chains.
  A public chain has not been tried end to end.
- **Server and domain.** Production mode has run on one machine over HTTPS with a local certificate, never on a public
  host.

## Product decisions

- What happens when a paid order is never shipped. The buyer cannot cancel, review or get a refund in the app.
- Whether a seller may mark an order paid when payments are off.
- Refunds are made by hand in Razorpay. `refund_due` has no "refunded" state after it.
- Trust-score weights (`services/reviews/score.js`) are a first guess.

## Known limits

- No password reset and no email verification.
- Orders: `POST /orders` has no idempotency key.
- Ledger: the start-up index check reads every piece; a stuck relayer transaction is not replaced with a higher fee.
- Search and the ledger must run as one replica each.
- Categories cannot be renamed or deleted, and certificates cannot be removed.
- Device signing keys live unencrypted in the browser, one per account.
- Chat: only the latest 100 threads are listed, without unread markers.
- `scripts/backup-volumes.sh` stops the stack to copy the volumes; nothing schedules it.

## Ideas, not planned

Push notifications, replies to reviews, a phone app.
