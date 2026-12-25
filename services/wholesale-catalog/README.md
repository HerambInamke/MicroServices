# wholesale-catalog

Java 17 / Spring Boot · port **8083** · Postgres `catalog_db`.

Categories and wholesale products, with a minimum order quantity (MOQ) and bulk price tiers. It is also the
source of truth for prices: order-payment asks it for a quote, so a client can never set its own price.

## Endpoints

| Method & path | Who |
|---|---|
| `GET /categories`, `POST /categories` | public / admin |
| `GET /products?wholesalerId=&categoryId=...`, `GET /products/:id` | public |
| `POST /products`, `PATCH /products/:id`, `DELETE /products/:id` | wholesaler (owner for changes) |
| `POST /products/:id/price-tiers` | owner |
| `GET /products/:id/quote?qty=` | internal: the price for that quantity after MOQ and tiers |

Products carry `imageIds`: up to 8 media ids in display order, the first being the cover. `POST` and `PATCH` accept it
(a `PATCH` without it keeps the images, `[]` removes them). Only the id's format is checked, not that the media exists.
An image is served at `/api/v1/media/{id}/content`.

Deleting a product removes it for good. Orders keep their own copy of the price and quantity; pieces and designs keep
the product id, which then answers 404 here.

## Events

Publishes `ProductCreated`, `ProductUpdated` and `ProductDeleted` on the `product.changed` topic keyed by product id
(one topic keeps a product's events in order), which search and analytics consume.

Events go through a transactional outbox: `EventPublisher` writes each one to the `outbox` table inside the product
change's transaction, and `OutboxRelay` sends them to Kafka every second, in order, deleting each once acknowledged.
An event is never lost to a Kafka outage; delivery is at least once, with a stable `eventId`.

## Configuration

`DB_URL` (JDBC), `DB_USER`, `DB_PASS`, `KAFKA_BROKERS`, `PORT`.

## Tests

```bash
mvn -q test   # in-memory H2, no services needed
```
