import unittest

from app.receipt import receipt_line


class TestReceiptLine(unittest.TestCase):
    @unittest.skip("TODO(test): ORD-T2.AC1")
    def test_the_line_shows_the_padded_id_and_the_total(self):
        """@covers receipt_line @ac ORD-T2.AC1 @kind example @origin skeleton
        @catches the id or the total on the line is wrong
        """
