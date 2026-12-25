# order-payment

Python/FastAPI · port **8084** · Postgres `order_db`.

Bulk orders and Razorpay payments. Order prices come from the catalog's quote, and stock is reserved through
inventory-sync before the order is saved. One order belongs to one wholesaler.

A line may carry the `offerId` of an accepted chat offer: order-payment reads it from chat's internal
`GET /chat/offers/:id` and the line then uses the offer's unit price instead of the catalog tier. The offer must be
accepted (409 `OFFER_NOT_ACCEPTED`), made to the caller (403), and match the order's wholesaler, the line's product
and its qty (422 `OFFER_MISMATCH`). An offer prices one order line ever: `order_items.offer_id` is UNIQUE, so a
second use, even a concurrent one, gets 409 `OFFER_ALREADY_USED` (also after that order is cancelled).

Status flow: `placed → confirmed → paid → shipped → delivered`, with `cancelled` possible from placed or
confirmed, by the wholesaler or the retailer (cancelling releases the stock). Only a verified Razorpay webhook can
set `paid`.

While payments are configured, orders still unpaid `UNPAID_ORDER_HOURS` after they were placed or, once confirmed,
after confirmation are cancelled automatically.

## Payments

- A payment can start once the order is confirmed. Repeated calls, also after a failed attempt, return the same open
  Razorpay order, so an order cannot be paid through two of them.
- Every order carries `paymentStatus`: `null` (no payment started), `created`, `captured` or `refund_due`.
- `refund_due` means money was captured that does not pay for the order: it was cancelled meanwhile, or the amount or
  currency differs. It is logged as an error, sends no `payment.completed`, and **must be refunded by hand** in the
  Razorpay dashboard. To list them: `SELECT order_id, razorpay_payment_id FROM payments WHERE status = 'refund_due'`.
- A capture for a Razorpay order this service does not know is logged as an error and acknowledged.
- The webhook answers 2xx only when the event was handled; any failure of ours is a 5xx, which Razorpay retries.
- Payments must be captured automatically (a Razorpay dashboard setting); `payment.authorized` is ignored.

## Stock reservations

`sweeps.py` closes reservations from the `stock_releases` table, retrying until inventory confirms, so a crash or an
inventory outage cannot leave stock reserved. A row is saved before stock is reserved and deleted when the order is
saved; if that never happens the stock is released after 5 minutes. Cancelling queues a release, paying queues a
settle. The sweeps are safe with several replicas.

## Endpoints

| Method & path | Who |
|---|---|
| `POST /orders` `{items: [{productId, qty, offerId?}]}` | retailer |
| `GET /orders?status=...` | own orders (retailer or wholesaler); admin sees all |
| `GET /orders/:id` | the order's retailer or wholesaler, or an admin |
| `PATCH /orders/:id/status` `{status}` | the order's wholesaler (allowed transitions only, else 409); its retailer may set `cancelled` |
| `POST /orders/:id/payment` → `{razorpayOrderId, amount, currency, keyId}` (amount in paise) | the order's retailer, once confirmed |
| `POST /payments/webhook` | Razorpay (HMAC signature in `X-Razorpay-Signature`, body up to 1 MiB) |

## Events

Publishes `order.placed`, `order.status.changed` (adds `previousStatus`, and `cancelledBy`: `retailer`, `wholesaler` or
`system` when cancelled) and `payment.completed`, with payload
`{orderId, retailerId, wholesalerId, status, total, currency}`.

Events go through a transactional outbox (`outbox.py`): each one is written to the `outbox` table in the same
transaction as the order change, and a relay thread sends them to Kafka in order and deletes them once acknowledged.
An event is never lost to a Kafka outage; delivery is at least once, with a stable `eventId` that consumers de-duplicate on.

## Configuration

`DB_URL`, `KAFKA_BROKERS`, `CATALOG_URL`, `INVENTORY_URL`, `CHAT_URL`, `PORT`. Optional `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`
and `RAZORPAY_WEBHOOK_SECRET`; unless all three are set the payment endpoints answer 503 `PAYMENTS_NOT_CONFIGURED`.
Optional `UNPAID_ORDER_HOURS` (default 72, must be positive), used only when payments are configured.

## Migrations

The schema is managed by Alembic (`migrations/versions/`); `alembic upgrade head` runs on start. Databases created
by the old `create_all` are adopted by the baseline `0001`. To change the schema, edit `models.py`, then from this
directory run `DB_URL=postgresql+psycopg://... alembic revision --autogenerate -m "add offer_id to order items" --rev-id 0002`,
review the generated file and commit it. `test_migrations_match_models` fails if `models.py` and the migrations drift.

## Tests

```bash
pip install -r requirements-dev.txt
TEST_DB_URL=postgresql+psycopg://root:rootpassword@localhost:5432/order_test pytest -q
```
