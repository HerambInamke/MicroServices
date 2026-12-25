"""Kafka events -> events_log rows. Order lines become one row each so product and category queries stay flat."""

import json
import logging
import time
from datetime import datetime
from decimal import Decimal

import httpx

log = logging.getLogger("analytics")

TOPICS = [
    "order.placed", "order.status.changed", "payment.completed",
    "piece.registered", "piece.handoff.signed",
    "product.changed",
]


def rows(event: dict, category_of) -> list[dict]:
    """category_of(productId) -> categoryId or 0 when unknown."""
    p, kind = event["payload"], event["eventType"]
    base = {
        "event_id": event["eventId"], "line": 0, "event_type": kind,
        "ts": datetime.fromisoformat(event["timestamp"].replace("Z", "+00:00")),
        "order_id": "", "product_id": 0, "wholesaler_id": "", "category_id": 0,
        "status": "", "qty": 0, "amount": Decimal("0"), "metadata": json.dumps(p, default=str),
    }
    if kind == "OrderPlaced":
        return [
            base | {
                "line": i, "order_id": p["orderId"], "wholesaler_id": p["wholesalerId"], "status": p["status"],
                "product_id": int(item["productId"]), "category_id": category_of(int(item["productId"])),
                "qty": int(item["qty"]), "amount": Decimal(str(item["unitPrice"])) * int(item["qty"]),
            }
            for i, item in enumerate(p["items"])
        ]
    if kind in ("OrderStatusChanged", "PaymentCompleted"):
        amount = Decimal(str(p["total"])) if kind == "PaymentCompleted" else Decimal("0")
        return [base | {"order_id": p["orderId"], "wholesaler_id": p["wholesalerId"], "status": p["status"], "amount": amount}]
    if kind.startswith("Product"):
        return [base | {"product_id": int(p["productId"]), "wholesaler_id": p.get("wholesalerId") or "", "category_id": int(p.get("categoryId") or 0)}]
    # Piece events: kept for the record; productId may be absent.
    return [base | {"product_id": int(p.get("productId") or 0)}]


class CategoryLookup:
    """productId -> categoryId from the catalog, cached; a product's category rarely changes."""

    def __init__(self, base_url: str):
        self._http = httpx.Client(base_url=base_url, timeout=5.0)
        self._cache: dict[int, int] = {}

    def __call__(self, product_id: int) -> int:
        if product_id not in self._cache:
            try:
                res = self._http.get(f"/products/{product_id}")
                res.raise_for_status()
                self._cache[product_id] = int(res.json()["data"].get("categoryId") or 0)
            except (httpx.HTTPError, ValueError, KeyError):
                # The line is filed under category 0 until an admin runs backfill().
                log.warning("no category for product %s", product_id)
                return 0
        return self._cache[product_id]


def backfill(store, category_of) -> int:
    """Re-inserts order lines stuck at category 0 with their real category; the same (event_id, line) replaces the old row.
    Products the catalog still can't place (deleted, or catalog down again) stay at 0 until the next run."""
    fixed = [r | {"category_id": c} for r in store.uncategorized() if (c := category_of(r["product_id"]))]
    store.insert(fixed)
    return len(fixed)


MAX_REFUSALS = 30


def ingest(store, category_of, value: bytes, where: str, wait: float = 2.0) -> None:
    """Stores one event. An unreadable event is skipped; while ClickHouse is down this waits instead of losing the event.
    A row that a reachable ClickHouse keeps refusing for about a minute is skipped, so it cannot block the partition."""
    try:
        batch = rows(json.loads(value), category_of)
    except Exception:  # noqa: BLE001 - whatever is wrong with it, the next event must still be read
        log.exception("skipping unreadable event at %s", where)
        return
    refused = 0
    while True:
        try:
            return store.insert(batch)
        except Exception as e:  # noqa: BLE001 - the driver raises many types; ping tells an outage from a bad row
            refused += store.ping()
            if refused == MAX_REFUSALS:
                log.exception("skipping event refused by clickhouse at %s", where)
                return
            log.warning("could not store event at %s, retrying: %s", where, e)
            time.sleep(wait)


def run(store, category_of, brokers: str) -> None:
    """Blocking poll loop; main.py runs it in a daemon thread."""
    from confluent_kafka import Consumer, KafkaException  # imported lazily so tests don't need librdkafka

    consumer = Consumer({
        "bootstrap.servers": brokers, "group.id": "analytics", "auto.offset.reset": "earliest",
        # Topics are auto-created by the first producer; notice them in seconds, not the 5-minute default.
        "topic.metadata.refresh.interval.ms": 10000,
        # Only offsets of handled events are committed (store_offsets below), so a crash replays instead of losing one.
        "enable.auto.offset.store": False,
    })
    consumer.subscribe(TOPICS)
    while True:
        msg = consumer.poll(1.0)
        if msg is None:
            continue
        if msg.error():
            log.warning("kafka: %s", msg.error())
            continue
        ingest(store, category_of, msg.value(), f"{msg.topic()}[{msg.partition()}]@{msg.offset()}")
        try:
            consumer.store_offsets(msg)
        except KafkaException as e:
            # A long ClickHouse outage lost us the partition; the event comes again and is de-duplicated.
            log.warning("offset not stored: %s", e)
