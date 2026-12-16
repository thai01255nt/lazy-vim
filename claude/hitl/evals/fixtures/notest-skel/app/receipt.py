"""Receipt lines of orders."""
from app.orders import order_total


def receipt_line(order_id: int, prices_cents: list[int]) -> str:
    """The receipt line of an order: its formatted id, a colon, a space and its total as a decimal amount.

    @task ORD-T2 @impl agent @status skeleton @prio 1
    @calls format_order_id, format_cents, order_total
    @concurrency none
    """
    # TODO(impl): 1. format the order id
    # TODO(impl): 2. total the prices and format the amount
    # TODO(impl): 3. join them as "<id>: <amount>"
    raise NotImplementedError("TODO(impl): receipt_line")


def format_order_id(order_id: int) -> str:
    """The order id as "ORD-" followed by the number padded to 4 digits.

    @task ORD-T2 @impl agent @status skeleton @prio 2
    @concurrency none
    """
    # TODO(impl): 1. pad the number to 4 digits after "ORD-"
    raise NotImplementedError("TODO(impl): format_order_id")


def format_cents(cents: int) -> str:
    """An amount in cents as a decimal number with 2 digits after the point.

    @task ORD-T2 @impl agent @status skeleton @prio 3
    @concurrency none
    """
    # TODO(impl): 1. divide by 100, keep 2 digits
    raise NotImplementedError("TODO(impl): format_cents")
