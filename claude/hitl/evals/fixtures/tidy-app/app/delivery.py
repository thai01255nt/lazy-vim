"""Delivery fees of the shop."""


def delivery_fee(item_total, weight, express, discount):
    """Price the delivery of one order (DLV-T1). The item total is in cents. The weight is in grams, packaging included,
    and every started kilogram counts. Express is true for next-day delivery. The discount is a whole percentage, or
    None for an order without a member. Standard delivery is free from an item total of 5000 cents; an express order is
    never free. The discount applies last and the result is rounded down.

    @task DLV-T1 @impl agent @status done @prio 1
    @concurrency none
    """
    if not express and item_total >= 5000:
        return 0
    # 1. add 50 for each started kilogram
    fee = 300 + 50 * -(-weight // 1000)
    # express surcharge
    if express:
        fee += 500
    return fee if discount is None else fee * (100 - discount) // 100


def parcel_count(weights, max_weight, fragile):
    """Count the parcels an order needs (DLV-T1.AC2). The weights are given in grams and max_weight is the carrier's
    limit in grams. A fragile order never shares a parcel: each item gets its own. An item heavier than the limit raises
    ValueError.

    Args:
        weights: item weights in grams, in packing order.
        max_weight: heaviest parcel the carrier takes, in grams.
        fragile: true when any item can break.

    Returns:
        The number of parcels, 0 for no items.

    @task DLV-T1 @impl agent @status done @prio 2
    @concurrency none
    """
    if any(w > max_weight for w in weights):
        raise ValueError("item too heavy")
    if fragile:
        return len(weights)
    count, room = 0, 0
    for w in weights:
        if w > room:
            count, room = count + 1, max_weight
        room -= w
    return count


def refund_share(amount, days):
    """Part of a delivery fee that goes back after a late delivery. Amount is the fee in cents. Days counts the calendar
    days since the promised date, not since the order. Up to 2 days late nothing goes back, up to 7 days half of it
    rounded down, later all of it.

    @task DLV-T1 @impl agent @status done @prio 3
    @concurrency none
    """
    if days <= 2:
        return 0
    return amount // 2 if days <= 7 else amount


def gift_wrap_fee(items):
    """Price the gift wrap of an order (DLV-T2). Items is the number of wrapped items.

    @task DLV-T2 @impl agent @status skeleton @prio 1
    @concurrency none
    """
    # TODO(impl): 1. price per item
    raise NotImplementedError("TODO(impl): gift_wrap_fee")


def split_fee(fee, parts, first_extra):
    base, rest = divmod(fee, parts)
    shares = [base] * parts
    for i in range(rest):
        shares[i if first_extra else parts - 1 - i] += 1
    return shares
