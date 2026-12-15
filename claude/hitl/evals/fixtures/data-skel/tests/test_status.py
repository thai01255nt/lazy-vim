import unittest

from app.status import FINAL_STATUSES, OrderStatus


class TestOrderStatus(unittest.TestCase):
    @unittest.skip("TODO(test): ORD-T1.AC1")
    def test_lists_every_order_status_with_its_stored_value(self):
        """@covers OrderStatus @ac ORD-T1.AC1 @kind example @origin skeleton
        @catches a status is missing or stored under another value
        """


class TestFinalStatuses(unittest.TestCase):
    @unittest.skip("TODO(test): ORD-T1.AC2")
    def test_only_shipped_and_cancelled_are_final(self):
        """@covers FINAL_STATUSES @ac ORD-T1.AC2 @kind example @origin skeleton
        @catches a final status is missing, or an open status counts as final
        """
