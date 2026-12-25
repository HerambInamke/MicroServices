"""Search API with a fake index and sources; TEST_ES_URL adds the real Elasticsearch tests."""

import json
import os
import threading
import uuid

import pytest
from elasticsearch import ApiError, ConnectionError
from elastic_transport import ApiResponseMeta, HttpHeaders, NodeConfig
from fastapi.testclient import TestClient

import consumer
from app import create_app
from clients import UpstreamError
from index import MAPPINGS, SearchIndex, _stored, product_doc


class FakeIndex:
    def __init__(self):
        self.docs = {}
        self.resets = 0
        self.lock = threading.Lock()

    def upsert(self, doc):
        self.docs[(doc["type"], str(doc["id"]))] = doc

    def delete(self, doc_type, doc_id):
        self.docs.pop((doc_type, str(doc_id)), None)

    def reset(self):
        self.resets += 1
        self.docs = {}

    def bulk(self, docs):
        for d in docs:
            self.upsert(d)

    def search(self, q, doc_type, page, limit):
        hits = [d for d in self.docs.values() if q.lower() in d["name"].lower() and doc_type in (None, d["type"])]
        return hits[(page - 1) * limit : page * limit], len(hits)

    def suggest(self, q):
        return [d["name"] for d in self.docs.values() if d["name"].lower().startswith(q.lower())]


class FakeSource:
    def __init__(self, name, rows):
        self.name, self.rows, self.down = name, rows, False

    def all(self):
        if self.down:
            raise UpstreamError(self.name)
        return self.rows


PRODUCTS = [{"id": 1, "name": "Kanjeevaram Silk", "description": "silk", "wholesalerId": "w1", "categoryId": 3, "basePrice": 2500}]
PROFILES = [{"userId": "w1", "businessName": "Smoke Silks", "businessType": "wholesaler"}]
DESIGNS = [{"id": "d1", "productId": 1, "wholesalerId": "w1"}]
ADMIN = {"X-User-Id": "a1", "X-User-Role": "admin"}


@pytest.fixture
def ctx():
    index = FakeIndex()
    sources = [FakeSource("catalog", PRODUCTS), FakeSource("business-profile", PROFILES), FakeSource("counterfeit-detection", DESIGNS)]
    return TestClient(create_app(index, *sources)), index, sources


def test_reindex_is_admin_only_and_indexes_every_source(ctx):
    client, index, _ = ctx
    assert client.post("/search/reindex").status_code == 401
    assert client.post("/search/reindex", headers={"X-User-Id": "w1", "X-User-Role": "wholesaler"}).status_code == 403

    res = client.post("/search/reindex", headers=ADMIN)
    assert res.json()["data"] == {"products": 1, "wholesalers": 1, "designs": 1}
    assert index.docs[("design", "d1")]["name"] == "Kanjeevaram Silk"  # found by its product's name
    assert index.docs[("wholesaler", "w1")]["name"] == "Smoke Silks"


def test_reindex_source_down_keeps_the_index(ctx):
    client, index, sources = ctx
    index.upsert({"type": "product", "id": 9, "name": "kept"})
    sources[2].down = True
    res = client.post("/search/reindex", headers=ADMIN)
    assert (res.status_code, res.json()["error"]["code"]) == (502, "UPSTREAM_UNAVAILABLE")
    assert index.resets == 0 and ("product", "9") in index.docs


def test_search_filters_pages_and_validates(ctx):
    client, _, _ = ctx
    client.post("/search/reindex", headers=ADMIN)
    body = client.get("/search", params={"q": "kanjeevaram"}).json()
    assert {d["type"] for d in body["data"]} == {"product", "design"}
    assert body["meta"] == {"page": 1, "limit": 20, "total": 2, "hasMore": False}
    assert [d["type"] for d in client.get("/search", params={"q": "kanjeevaram", "type": "design"}).json()["data"]] == ["design"]
    assert client.get("/search", params={"q": "kanjeevaram", "limit": 1}).json()["meta"]["hasMore"] is True

    assert client.get("/search").status_code == 400
    assert client.get("/search", params={"q": "  "}).status_code == 400
    assert client.get("/search", params={"q": "x", "type": "order"}).status_code == 400
    assert client.get("/search/suggest", params={"q": "smo"}).json()["data"] == ["Smoke Silks"]


def test_consumer_handles_product_events():
    assert "product.changed" in consumer.TOPICS  # one topic keyed by product id keeps a product's events in order
    index = FakeIndex()
    payload = {"productId": 7, "wholesalerId": "w1", "name": "Banarasi", "description": None, "categoryId": 1, "basePrice": 99.5, "moq": 1}
    consumer.handle(index, {"eventType": "ProductCreated", "payload": payload})
    assert index.docs[("product", "7")]["basePrice"] == 99.5
    consumer.handle(index, {"eventType": "ProductUpdated", "payload": payload | {"name": "Banarasi Silk"}})
    assert index.docs[("product", "7")]["name"] == "Banarasi Silk"
    consumer.handle(index, {"eventType": "ProductDeleted", "payload": {"productId": 7}})
    assert index.docs == {}


def test_consumer_handles_design_events():
    index = FakeIndex()
    payload = {"designId": "d9", "productId": 7, "productName": "Banarasi", "wholesalerId": "w1"}
    consumer.handle(index, {"eventType": "DesignRegistered", "payload": payload})
    assert index.docs[("design", "d9")] == {"type": "design", "id": "d9", "name": "Banarasi", "description": "",
                                           "wholesalerId": "w1", "productId": 7}
    consumer.handle(index, {"eventType": "DesignDeleted", "payload": {"designId": "d9"}})
    assert index.docs == {}


def test_product_documents_carry_image_ids():
    row = PRODUCTS[0]
    assert product_doc(row)["imageIds"] == []  # an event replayed from before images existed
    assert product_doc(row | {"imageIds": ["m2", "m1"]})["imageIds"] == ["m2", "m1"]


class FakeES:
    """Just enough of the client for SearchIndex: one existing index with an old and a new product."""

    def __init__(self):
        self.indices, self.calls = self, []

    def exists(self, index):
        return True

    def put_mapping(self, **kw):
        self.calls.append(kw)

    def search(self, **kw):
        sources = [{"type": "product", "id": "1"}, {"type": "product", "id": "2", "imageIds": ["m1"]}, {"type": "design", "id": "d1"}]
        return {"hits": {"total": {"value": 3}, "hits": [{"_source": s} for s in sources]}}


def test_existing_index_gains_the_mapping_and_old_documents_return_no_images():
    es = FakeES()
    index = SearchIndex(es)
    index.ensure()
    assert es.calls == [{"index": "search", "properties": {"imageIds": MAPPINGS["properties"]["imageIds"]}}]
    hits, _ = index.search("silk", None, 1, 10)
    assert [h.get("imageIds") for h in hits] == [[], ["m1"], None]


def test_bulk_skips_refused_documents_but_reports_an_overloaded_cluster(monkeypatch):
    status = 400

    def streaming_bulk(client, actions, **kw):  # what helpers.bulk consumes
        yield True, {"index": {"_id": "product:1", "status": 201}}
        yield False, {"index": {"_id": "product:2", "status": status, "error": {"type": "x"}}}

    monkeypatch.setattr("elasticsearch.helpers.actions.streaming_bulk", streaming_bulk)
    index = SearchIndex(FakeES())
    index.bulk([product_doc(PRODUCTS[0])])
    status = 429
    with pytest.raises(RuntimeError):
        index.bulk([product_doc(PRODUCTS[0])])


def api_error(status):
    return ApiError("boom", ApiResponseMeta(status, "1.1", HttpHeaders(), 0.0, NodeConfig("http", "es", 9200)), {})


def test_consumer_waits_out_an_outage_but_skips_poison():
    index, failures = FakeIndex(), [ConnectionError("down"), api_error(503), api_error(429)]
    upsert = index.upsert

    def flaky(doc):
        if failures:
            raise failures.pop(0)
        upsert(doc)

    index.upsert = flaky
    raw = json.dumps({"eventType": "ProductCreated", "payload": {"productId": 7, "wholesalerId": "w1", "name": "Banarasi"}}).encode()
    consumer.process(index, raw, "t[0]@1", retry_seconds=0)
    assert ("product", "7") in index.docs and not failures

    for poison in (b"{oops", b"{}", None, b'{"eventType": "ProductCreated", "payload": {}}'):
        consumer.process(index, poison, "t[0]@2", retry_seconds=0)
    failures.append(api_error(400))  # Elasticsearch refuses the document itself
    consumer.process(index, raw, "t[0]@3", retry_seconds=0)
    assert not failures and not index.lock.locked()


def test_events_wait_for_a_running_reindex(ctx):
    client, index, sources = ctx
    raw = json.dumps({"eventType": "ProductCreated", "payload": {"productId": 7, "wholesalerId": "w1", "name": "Banarasi"}}).encode()
    event = threading.Thread(target=consumer.process, args=(index, raw, "t[0]@1"))
    read = sources[0].all

    def read_while_an_event_arrives():
        event.start()
        event.join(0.1)  # blocked by the reindex
        return read()

    sources[0].all = read_while_an_event_arrives
    client.post("/search/reindex", headers=ADMIN)
    event.join(5)
    assert ("product", "7") in index.docs  # not wiped with the old index


@pytest.mark.skipif(not os.getenv("TEST_ES_URL"), reason="TEST_ES_URL not set")
def test_real_index_fuzzy_search_and_suggest():
    from elasticsearch import Elasticsearch

    from index import wholesaler_doc

    index = SearchIndex(Elasticsearch(os.environ["TEST_ES_URL"]), name=f"search-test-{uuid.uuid4().hex[:8]}")
    try:
        index.ensure()
        index.ensure()
        index.bulk([product_doc(PRODUCTS[0]), wholesaler_doc(PROFILES[0])])
        hits, total = index.search("kanjivaram", None, 1, 10)  # typo
        assert total == 1 and hits[0]["id"] == "1" and "suggest" not in hits[0]
        assert index.search("silks", "wholesaler", 1, 10)[0][0]["name"] == "Smoke Silks"
        assert index.suggest("kanj") == ["Kanjeevaram Silk"]

        index.upsert(product_doc({**PRODUCTS[0], "id": 2, "name": "Paithani"}))
        index.delete("product", 2)
        index.delete("product", 2)  # already gone: no error
        index.es.indices.refresh(index=index.name)
        assert index.search("paithani", None, 1, 10)[1] == 0
    finally:
        index.es.indices.delete(index=index.name)


@pytest.mark.skipif(not os.getenv("TEST_ES_URL"), reason="TEST_ES_URL not set")
def test_real_index_from_before_images_keeps_working():
    from elasticsearch import Elasticsearch

    index = SearchIndex(Elasticsearch(os.environ["TEST_ES_URL"]), name=f"search-test-{uuid.uuid4().hex[:8]}")
    old = {k: v for k, v in MAPPINGS["properties"].items() if k != "imageIds"}
    try:
        index.es.indices.create(index=index.name, mappings={"properties": old})
        doc = {k: v for k, v in product_doc(PRODUCTS[0]).items() if k != "imageIds"}
        index.es.index(index=index.name, id="product:1", document=_stored(doc))

        index.ensure()
        # One refused document (a reserved character in the completion field) does not lose the rest.
        index.bulk([product_doc(PRODUCTS[0] | {"id": 3, "name": "bad\x1fname"}), product_doc(PRODUCTS[0] | {"id": 2, "imageIds": ["m2", "m1"]})])
        hits, total = index.search("kanjeevaram", "product", 1, 10)
        assert total == 2
        assert {h["id"]: h["imageIds"] for h in hits} == {"1": [], "2": ["m2", "m1"]}
    finally:
        index.es.indices.delete(index=index.name)
