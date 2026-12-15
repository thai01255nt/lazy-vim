"""Order statuses."""
from enum import Enum


class OrderStatus(Enum):
    """The statuses an order goes through; the value is the stored string.

    @task ORD-T1 @impl agent @status skeleton @prio 1
    @concurrency none
    """
    NEW = "new"
    PAID = "paid"
    SHIPPED = "shipped"
    CANCELLED = "cancelled"


FINAL_STATUSES = frozenset({OrderStatus.SHIPPED, OrderStatus.CANCELLED})
"""Statuses that end an order: no other status follows them.

@task ORD-T1 @impl agent @status skeleton @prio 2
@concurrency none
"""
