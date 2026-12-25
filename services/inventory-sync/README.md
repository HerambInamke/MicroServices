# inventory-sync

Rust (axum) · port **8090** · Redis db 0.

Stock per product and warehouse. Order reservations are atomic Lua scripts: an order either reserves every
line or nothing, so stock can never be oversold. An order's reservation ends in one of two ways: `release` puts the
stock back (cancelled, or never saved) and `settle` only forgets it (paid). Repeating either is harmless.

## Endpoints

| Method & path | Who |
|---|---|
| `GET /inventory/:productId` → `{total, warehouses}` | public |
| `PATCH /inventory/:productId` `{warehouseId, delta}` | the product's wholesaler (checked against the catalog) |
| `POST /inventory/reserve` `{orderId, items}`, `POST /inventory/release` and `POST /inventory/settle` `{orderId}` | **internal**, order-payment only; not public, and requests carrying `X-User-*` identity get 403 |

## Configuration

`REDIS_URL`, `CATALOG_URL`, `PORT`.

## Tests

```bash
TEST_REDIS_URL=redis://localhost:6379/15 cargo test
```
