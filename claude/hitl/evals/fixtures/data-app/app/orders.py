"""Orders of the shop."""


def order_total(prices_cents: list[int]) -> int:
    """Sum of the item prices of an order, in cents; an empty order totals 0."""
    return sum(prices_cents)
