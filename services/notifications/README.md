# notifications

Go · port **8092** · Redis db 1.

Turns platform events into a per-user inbox, and pushes new items live over a WebSocket.

| Event | Who is notified |
|---|---|
| `order.placed` | wholesaler |
| `payment.completed` | wholesaler and retailer |
| `order.status.changed` | retailer; a cancellation goes to the wholesaler when `cancelledBy` is `retailer`, to both when it is `system` |
| `piece.handoff.offered` | the user the piece is offered to |
| `piece.handoff.signed` | previous owner |
| `chat.message.sent` | the other participant |
| `chat.offer.updated` (accepted/declined) | the offer's sender |

Each notification carries `type` (the event), and `refType` + `refId` to open what it is about: `order`, `piece` or
`thread` (a chat). Topics that do not exist yet are fine: the consumer picks them up once they appear.

## Endpoints

| Method & path | Who |
|---|---|
| `GET /notifications?unread=true` | own inbox, newest first (last 200, kept 30 days) |
| `PATCH /notifications/:id/read` | owner (someone else's id gives 404) |
| `GET /ws/notifications` (WebSocket) | own live stream, at most 5 open per user |

Storing a notification is one Lua script: deduplicate by `eventId` and recipient, store, publish to `notify:{userId}`.
A redelivered event therefore never creates a duplicate or pushes twice.

The socket only sends: a client frame over 1 KB closes it. On SIGTERM the service finishes open requests, leaves the
consumer group and exits; an event that was not stored yet is replayed.

## Configuration

`REDIS_URL`, `KAFKA_BROKERS`, `PORT`.

## Tests

```bash
go test ./...
TEST_REDIS_URL=redis://localhost:6379/15 go test ./...   # plus real Redis (flushes that db)
```
