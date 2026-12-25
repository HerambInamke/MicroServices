# search

Python/FastAPI · port **8089** · Elasticsearch.

Full-text search over products, wholesalers and designs. Products and designs stay in sync through events;
wholesalers appear on the next admin reindex, which rebuilds everything from the source services.

## Endpoints

| Method & path | Who |
|---|---|
| `GET /search?q=&type=product\|wholesaler\|design` | public |
| `GET /search/suggest?q=` | public |
| `POST /search/reindex` | admin |

Products carry `imageIds` (media ids, the first is the cover); products indexed before images existed return `[]`.
On start the service adds that field to an existing index, so an upgrade needs no reindex.

A reindex empties the index and fills it again, so searches return little for a few seconds. Events wait until it ends.

## Events

Consumes `product.changed` (catalog) and `design.changed`
(counterfeit-detection), group `search`. While Elasticsearch is down the consumer waits and retries; an event that
can never be applied is logged and skipped. Run one replica: the reindex lock lives in the process.

## Configuration

`ELASTICSEARCH_URL`, `KAFKA_BROKERS`, `CATALOG_URL`, `PROFILE_URL`, `COUNTERFEIT_URL`, `PORT`.

## Tests

```bash
pip install -r requirements-dev.txt && pytest -q
TEST_ES_URL=http://localhost:9200 pytest -q   # plus real Elasticsearch
```
