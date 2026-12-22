# Python skeleton patterns

Rules: every target symbol gets intent docstring + reserved tags + numbered `# TODO(impl):` steps + the sentinel raise.
Data (an enum, a dataclass, a module constant) is the exception: written complete, see § Data.
The sentinel MUST be `raise NotImplementedError("TODO(impl): <ref>")` (the adapter detects it).
Tag lines contain only reserved tags (see `../tag-grammar.md`). Keep full type hints.
When an `Args:` block is needed and what a class docstring holds: `../tag-grammar.md` §2 "Arguments", "Class docstrings".
Step wording: each numbered step is a short intent label that says WHAT the block does (2-8 words, e.g.
`1. parse args`, `3. validate billing stream key type`), not pseudo-code that restates the line below it. It stays in
the code as the `n.` comment after implementation, so write it for a reader of the finished code. Add a short "why"
only when it is not obvious (`3. validate stream key type (before any write: no rollback)`). Rules, edge cases and
error behaviour belong in the intent docstring (the test-author's contract), not in the steps. No ids (`<KEY>-T<n>`, `<KEY>-D<n>`, spec
ids) in steps. Numbered step comments inside classes/enums are deleted after implementation (only function bodies
keep them); a comment that says what a member means stays.

## Function / method stub (exact shape)

```py
def apply_discount(order: Order, pct: Decimal) -> Order:
    """Apply pct% discount once; total never negative.

    pct outside 0..100 -> ValueError; an already discounted order is returned unchanged.

    @task PWR-T2 @impl manual @status skeleton @prio 2
    @dec PWR-D1
    @calls round_money
    @concurrency none
    """
    # TODO(impl): 1. validate pct range
    # TODO(impl): 2. skip an already discounted order
    raise NotImplementedError("TODO(impl): apply_discount")
```

With 3 or more parameters, or one whose meaning its name and type do not give, an `Args:` block lists every parameter:

```py
def quote_shipping(order: Order, weight_grams: int, *, express: bool = False, coupon: str | None = None) -> int:
    """Price the delivery of one order, in cents.

    A free-delivery coupon beats every other rule; an unknown coupon is ignored.

    Args:
        order: only its destination counts, never its item prices.
        weight_grams: packed weight; 0 for a digital order.
        express: next-day delivery, charged on top of the normal price.
        coupon: code as the customer typed it; None when none was entered.

    @task PWR-T2 @impl agent @status skeleton @prio 3
    @concurrency none
    """
    # TODO(impl): 1. apply a free-delivery coupon
    # TODO(impl): 2. price by weight and speed
    raise NotImplementedError("TODO(impl): quote_shipping")
```

`@dec <KEY>-D<n>` (optional, 0–3 per task): only on symbols that embody a design decision (change `design.md`, cited in the task's **Why**) whose _cost if wrong_ matters.
Not hashed; adding it never needs re-approval.
Method: same inside the class; ref is `Class.method` (e.g. `"TODO(impl): Order.apply"`).
Async: `async def …`, `@concurrency async`.

## Modify an existing symbol (keep working code)

Rewrite the whole intent as one current contract; never append a sentence per task. Keep the intent to what this
symbol guarantees: an orchestrator lists the outcome order and names its callee or enum (`→ checkAlreadySettled`,
`statuses: SettleStatusEnum`) instead of re-explaining it. No ids in prose (`<KEY>-T<n>`, `<KEY>-D<n>`, spec or change ids): use `@dec`.

```py
def find_by_email(self, email: str) -> User | None:
    """Find a user by email, case-insensitive.

    @task PWR-T3 @impl agent @status skeleton @prio 1
    @concurrency none
    """
    # TODO(impl): 1. match email case-insensitively
    return next((u for u in self.users if u.email == email), None)  # existing code stays
```

Add the sentinel only when the whole body will be rewritten.

## New class

```py
class OrderService:
    """Applies pricing rules to orders.

    @task PWR-T2 @impl agent @status skeleton
    """

    def __init__(self, repo: OrderRepo) -> None:
        self.repo = repo
```

## Types needed by signatures (full types, no sentinel)

```py
@dataclass(frozen=True)
class DiscountInput:
    """Discount request."""
    order_id: str
    pct: Decimal
    # TODO(impl): define reason/audit fields
```

In a type tagged `@task <T>` (a data row, below), such a `TODO(impl)` line is implement work: the skeleton approval
leaves that body unlocked and the implementer completes it.

## Data: enum, dataclass, module constant (written complete)

A `### Symbols` row that holds data (a class without methods, a module constant): write every member, field or value
from the ACs and the spec; no steps, no sentinel. It counts as the task's code, so a task with only data needs no
function. `/hitl:approve <T> skeleton` locks the body; a test of it may pass at the tests lock (`passes (data)`).
A module constant is indexed only when its name is UPPER_CASE (`_MAX_RETRIES`, `HTTP2_PORT`) or it is annotated
`Final`; its intent and tags go in the string literal right after it, else in a `#` block directly above it.

```py
class PaymentMethod(Enum):
    """How a customer pays; the value is the stored string.

    @task PWR-T5 @impl agent @status skeleton @prio 1
    """
    CARD = "card"
    """Charged when the order is placed."""
    BANK_TRANSFER = "bank_transfer"
    """The order waits until the money arrives."""


class RetryLimits:
    """Limits of the payment retries; every wait is in seconds.

    @task PWR-T5 @impl agent @status skeleton @prio 3
    """
    MAX_ATTEMPTS: Final = 5
    """Attempts before the payment is given up, the first one included."""
    FIRST_WAIT_S: Final = 2
    """Wait before the second attempt; it doubles after each failure."""


MAX_ITEMS_PER_ORDER: Final = 50
"""Largest number of items in one order.

@task PWR-T5 @impl agent @status skeleton @prio 2
"""
```

## Test support stub (`@impl test-author`: fixture, fake, builder, test helper)

Same shape as a function stub, in a test file (`tests/conftest.py`, `tests/fakes.py`). The test-author writes the body
in `/hitl:test`, before the RED check, so a test fails inside the code under test and never inside the fixture
(`../tag-grammar.md` §2 "Test support"). The intent says what the tests may rely on (state, recorded calls), never
the value a test expects.

```py
@pytest.fixture
def fake_stripe() -> FakeStripe:
    """A Stripe stand-in that records every charge and answers with the configured outcome.

    @task PWR-T4 @impl test-author @status skeleton @prio 4
    @concurrency none
    """
    # TODO(impl): 1. start with no charges and a success outcome
    raise NotImplementedError("TODO(impl): fake_stripe")
```

## Test stubs (one per `new` test-plan row; no assertions yet)

unittest (default when pytest is absent):

```py
import unittest

class TestOrders(unittest.TestCase):
    @unittest.skip("TODO(test): PWR-T2.AC1")
    def test_rejects_a_discount_over_100_percent(self):
        """@covers apply_discount @ac PWR-T2.AC1 @kind example @origin skeleton
        @catches a discount over 100% makes the total negative
        """
```

pytest:

```py
import pytest

@pytest.mark.skip(reason="TODO(test): PWR-T2.AC1")
def test_rejects_a_discount_over_100_percent():
    """@covers apply_discount @ac PWR-T2.AC1 @kind example @origin skeleton
    @catches a discount over 100% makes the total negative
    """
```

Name: `test_<behaviour_in_domain_words>`, no planning id (ids live only in `@ac`, which may list several: a
`shared:` row adds its AC id there). Unique per module: Python keeps only the last of two functions with one name, and
the tests lock refuses it. unittest class = the Test plan row's seam (usually the covered symbol).
`@concurrency` ≠ none → add a `@kind concurrency` stub.

## After implementation (for reference)

`# TODO(impl): 1. x` becomes `# 1. x` and the sentinel is removed. Step comments stay.
