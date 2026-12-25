"""Background sweeps: close stock reservations in inventory, and cancel orders nobody paid for.

Both lock their rows with SKIP LOCKED, so several replicas can sweep at the same time.
"""

import logging
import time
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

from app import PAYABLE, cancel_order
from models import Order, StockRelease

log = logging.getLogger("order-payment")


def release_due(session_factory: sessionmaker, inventory, batch: int = 100) -> int:
    """Closes due reservations; inventory treats a repeat as a no-op. Returns how many were closed."""
    now = datetime.now(timezone.utc)
    with session_factory() as session:
        due = select(StockRelease).where(StockRelease.due_at <= now).order_by(StockRelease.due_at)
        done = 0
        for row in session.scalars(due.limit(batch).with_for_update(skip_locked=True)).all():
            if not (inventory.release(row.order_id) if row.restock else inventory.settle(row.order_id)):
                row.due_at = now + timedelta(minutes=1)  # inventory is probably down: stop, and retry later
                break
            session.delete(row)
            done += 1
        session.commit()
        return done


def cancel_unpaid(session_factory: sessionmaker, max_age: timedelta, batch: int = 100) -> int:
    """Cancels orders still unpaid max_age after they were placed or, once confirmed, after confirmation. Returns how many were cancelled."""
    with session_factory() as session:
        # updated_at moves only with the status, and a buyer can pay only once the order is confirmed.
        stale = select(Order).where(Order.status.in_(PAYABLE), Order.updated_at < datetime.now(timezone.utc) - max_age)
        orders = session.scalars(stale.order_by(Order.updated_at).limit(batch).with_for_update(skip_locked=True)).all()
        for order in orders:
            cancel_order(session, order, "system")
        session.commit()
        return len(orders)


def run_sweeps(session_factory: sessionmaker, inventory, unpaid_max_age: timedelta | None, idle_seconds: float = 30.0) -> None:
    """Blocking loop; main.py runs it in a daemon thread. unpaid_max_age None: unpaid orders are left alone."""
    while True:
        try:
            cancelled = cancel_unpaid(session_factory, unpaid_max_age) if unpaid_max_age else 0
            if release_due(session_factory, inventory) or cancelled:
                continue  # more may be waiting
        except Exception:  # noqa: BLE001 - e.g. the database is restarting; try again next round
            log.exception("sweep failed")
        time.sleep(idle_seconds)
