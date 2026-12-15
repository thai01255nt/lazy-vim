# Patterns and conventions
<!-- AUTO-GENERATED:BEGIN patterns -->
- Python 3.11, standard library only; one module per concept under `app/` (`app/orders.py`).
- snake_case functions, PascalCase classes, UPPER_CASE module constants; full type hints.
- Enums subclass `enum.Enum` and store lower-case string values.
- Tests: stdlib `unittest`, one file per module in `tests/test_<module>.py`, one `TestCase` class per symbol under test.
<!-- AUTO-GENERATED:END patterns -->
