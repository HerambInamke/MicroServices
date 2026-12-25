# counterfeit-detection

Python/FastAPI + CLIP (open_clip ViT-B-32, baked into the image) · port **8088** · Weaviate.

A registry of design images tied to catalog products. Anyone can check a photo against it. A second
wholesaler cannot register a design that matches one already registered.

## Endpoints

| Method & path | Who |
|---|---|
| `POST /designs` `{productId, mediaId}` | the product's wholesaler (409 `DESIGN_CONFLICT` if another seller's design matches) |
| `POST /designs/match` (multipart image) → best matches with scores | logged-in user |
| `GET /designs`, `GET /designs/:id` | public |
| `DELETE /designs/:id` | the design's wholesaler or an admin |

Uploads are cut off at 10 MiB while they are read, and photos above 80 megapixels are refused. Two photos are processed at
once; a request that waits 15 seconds for its turn gets 503 `BUSY`.

Deleting a product does not delete its designs: the pattern stays protected until its owner or an admin deletes it.

## Events

Publishes `DesignRegistered` `{designId, productId, productName, wholesalerId}` and `DesignDeleted` `{designId}`, both
on the `design.changed` topic keyed by design id (one topic keeps them in order), so Search lists designs as they
change. An admin reindex still rebuilds everything.

## Configuration

`WEAVIATE_URL`, `CATALOG_URL`, `MEDIA_URL`, `KAFKA_BROKERS`, `PORT`, and `MATCH_THRESHOLD` (optional).

**Known limitation:** the default threshold of 0.9 is a placeholder. It has not been calibrated on real saree
photos yet: on synthetic patterns, CLIP could not separate designs reliably.

## Tests

```bash
pip install -r requirements-dev.txt && pytest -q          # fake embedder and store
TEST_WEAVIATE_URL=http://localhost:8080 pytest -q          # plus real Weaviate
TEST_CLIP=1 CALIBRATION_DIR=<photos> pytest -s test_calibration.py   # threshold calibration on <design>/<photo>.jpg
```
