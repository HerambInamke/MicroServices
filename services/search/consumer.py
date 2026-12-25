"""Keeps the index in step with the catalog's product.changed and counterfeit-detection's design.changed events."""

import json
import logging
import time

from elasticsearch import ApiError, ConnectionError, ConnectionTimeout

from index import design_doc, product_doc

log = logging.getLogger("search")

TOPICS = ["product.changed", "design.changed"]


def handle(index, event: dict) -> None:
    p = event["payload"]
    match event["eventType"]:
        case "ProductDeleted":
            index.delete("product", p["productId"])
        case "DesignRegistered":
            design = {"id": p["designId"], "productId": p["productId"], "wholesalerId": p["wholesalerId"]}
            index.upsert(design_doc(design, {p["productId"]: p["productName"]}))
        case "DesignDeleted":
            index.delete("design", p["designId"])
        case _:
            index.upsert(product_doc(p))


def _transient(e: Exception) -> bool:
    return isinstance(e, (ConnectionError, ConnectionTimeout)) or (isinstance(e, ApiError) and (e.status_code == 429 or e.status_code >= 500))


def process(index, raw: bytes, where: str, retry_seconds: float = 2) -> None:
    """Applies one message. Waits out an Elasticsearch outage so no event is lost to it; skips an event that can never be applied."""
    while True:
        try:
            with index.lock:
                handle(index, json.loads(raw))
            return
        except Exception as e:  # noqa: BLE001 - one bad event must not stop the loop
            if not _transient(e):
                log.exception("skipping event at %s", where)
                return
            log.warning("elasticsearch unavailable, retrying event at %s: %s", where, e)
        time.sleep(retry_seconds)


def run(index, brokers: str) -> None:
    """Blocking poll loop; main.py runs it in a daemon thread."""
    from confluent_kafka import Consumer, KafkaException  # imported lazily so tests don't need librdkafka

    consumer = Consumer({
        "bootstrap.servers": brokers, "group.id": "search", "auto.offset.reset": "earliest",
        # The offset is stored after the event is applied, so a crash replays it (applying twice is harmless).
        "enable.auto.offset.store": False,
        # Topics are auto-created by the first producer; notice them in seconds, not the 5-minute default.
        "topic.metadata.refresh.interval.ms": 10000,
    })
    consumer.subscribe(TOPICS)
    while True:
        msg = consumer.poll(1.0)
        if msg is None:
            continue
        if msg.error():
            log.warning("kafka: %s", msg.error())
            continue
        process(index, msg.value(), f"{msg.topic()}[{msg.partition()}]@{msg.offset()}")
        try:
            consumer.store_offsets(message=msg)
        except KafkaException as e:
            # A long outage outlasted max.poll.interval.ms and the partition was revoked; the event is delivered again.
            log.warning("offset not stored: %s", e)
